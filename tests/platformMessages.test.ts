/**
 * Historial de correos y notificaciones, y tarjeta del inicio de la app.
 *
 * El servicio de correo es el real, con nodemailer simulado: aquí importa que
 * ningún PIN ni enlace llegue al historial.
 */
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import sharp from 'sharp';
import app from '../src/app';
import { addDays, mexicoDay } from '../src/helpers/mexicoTime';
import { BusinessModel } from '../src/models/business.model';
import { EmailLogModel } from '../src/models/emailLog.model';
import { FeatureFlagModel } from '../src/models/featureFlag.model';
import { HomeCardModel } from '../src/models/homeCard.model';
import { NotificationLogModel } from '../src/models/notificationLog.model';
import { PlatformAuditLogModel } from '../src/models/platformAuditLog.model';
import { PushLogModel } from '../src/models/pushLog.model';
import { RewardModel } from '../src/models/reward.model';
import { UserModel } from '../src/models/user.model';
import { UserPointsModel } from '../src/models/userPoints.model';
import * as emails from '../src/services/email.service';
import { resetFlagCache } from '../src/services/featureFlag.service';
import { resetCardCache } from '../src/services/homeCard.service';
import { notifyBusinessUsers, runEngagementBatch, runNotificationBatch } from '../src/services/notification.service';

const mockSendMail = jest.fn();
const mockMulticast = jest.fn();
const mockPush = jest.fn();
const mockS3 = jest.fn();
jest.mock('nodemailer', () => ({
    __esModule: true,
    default: { createTransport: () => ({ verify: jest.fn(), sendMail: (...args: unknown[]) => mockSendMail(...args) }) },
}));
jest.mock('@aws-sdk/client-s3', () => ({
    S3Client: jest.fn().mockImplementation(() => ({ send: (command: unknown) => mockS3(command) })),
    PutObjectCommand: jest.fn().mockImplementation((input: unknown) => input),
}));
jest.mock('stripe', () => jest.fn());
jest.mock('firebase-admin', () => ({
    __esModule: true,
    default: {
        initializeApp: jest.fn(),
        credential: { cert: jest.fn() },
        auth: () => ({
            verifyIdToken: async () => ({
                uid: 'uid-admin', email_verified: true, auth_time: Date.now() / 1000 - 60, firebase: { sign_in_provider: 'google.com' },
            }),
            getUsers: async () => ({ users: [], notFound: [] }),
        }),
        messaging: () => ({ sendEachForMulticast: mockMulticast, send: mockPush }),
    },
}));

const MODELS = [
    BusinessModel, EmailLogModel, FeatureFlagModel, HomeCardModel, NotificationLogModel, PlatformAuditLogModel, PushLogModel,
    RewardModel, UserModel, UserPointsModel,
] as unknown as mongoose.Model<any>[];

const TODAY = mexicoDay(new Date());
const admin = (method: 'get' | 'post' | 'patch', path: string) =>
    request(app)[method](`/platform-admin${path}`).set('Authorization', 'Bearer admin');
const visible = async (platform = 'ios') => (await request(app).get('/home-card').query({ platform })).body.card;
const newCard = (extra: object = {}) => ({
    title: 'Promo de fin de año', text: 'Dobles puntos', imageUrl: null, buttonLabel: 'Ver más', buttonUrl: 'https://rewardshub.com.mx/promo',
    platforms: ['ios', 'android'], startDay: TODAY, endDay: addDays(TODAY, 2), isActive: true, ...extra,
});
const create = (extra: object = {}) => admin('post', '/cards').send(newCard(extra));
const customer = (n: number, extra: object = {}) => UserModel.create({
    username: `Cliente ${n}`, email: `cliente${n}@test.com`, passHash: 'x', isVerified: true, ...extra,
});

let mongod: MongoMemoryReplSet;

beforeAll(async () => {
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'platform-messages-test' });
    await Promise.all(MODELS.map((m) => m.init()));
}, 120_000);

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(async () => {
    process.env.PLATFORM_ADMIN_UIDS = 'uid-admin';
    await Promise.all(MODELS.map((m) => m.deleteMany({})));
    resetFlagCache();
    resetCardCache();
    mockSendMail.mockReset().mockResolvedValue({ messageId: 'm1' });
    mockMulticast.mockReset();
    mockPush.mockReset().mockResolvedValue('ok');
    mockS3.mockReset().mockResolvedValue({});
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

describe('historial de correos', () => {
    it('un correo deja un solo registro, sin contenido', async () => {
        const business = await BusinessModel.create({ username: 'Café Luna', email: 'cafe@test.com', passHash: 'x' });
        await emails.sendAdminPinEmail('Cafe@test.com', 'Café Luna', 'PINSECRETO');

        expect(mockSendMail.mock.calls[0][0].html).toContain('PINSECRETO');
        const logs = await EmailLogModel.find().lean();
        expect(logs).toHaveLength(1);
        expect(Object.keys(logs[0]).sort()).toEqual(['__v', '_id', 'accountId', 'accountType', 'createdAt', 'recipient', 'result', 'type']);
        expect(logs[0]).toMatchObject({ type: 'admin_pin', recipient: 'cafe@test.com', accountType: 'business', result: 'accepted' });
        expect(String(logs[0].accountId)).toBe(business.id);
        expect(JSON.stringify(logs)).not.toMatch(/PINSECRETO|Luna/);
    });

    it('un envío fallido queda como fallido, solo con el código, y el error sigue su curso', async () => {
        mockSendMail.mockRejectedValue(Object.assign(new Error('535 clave SECRETA'), { code: 'EAUTH', responseCode: 535 }));
        await expect(emails.sendPasswordResetEmail('nadie@test.com', 'TOKENSECRETO')).rejects.toThrow('Email delivery failed');

        const logs = await EmailLogModel.find().lean();
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({ type: 'password_reset', result: 'failed', errorCode: 'EAUTH 535', accountId: null });
        expect(JSON.stringify(logs)).not.toMatch(/SECRET/);
    });

    it('si el historial falla, el correo se envía igual', async () => {
        jest.spyOn(EmailLogModel, 'create').mockRejectedValue(new Error('sin base de datos') as never);
        await expect(emails.sendVerificationEmail('a@test.com', 't')).resolves.toMatchObject({ success: true });
    });

    it('se borra a los 90 días', async () => {
        const indexes = await EmailLogModel.collection.indexes();
        expect(indexes.find((i) => i.key.createdAt)?.expireAfterSeconds).toBe(90 * 24 * 60 * 60);
    });

    it('el panel busca por correo y filtra los fallidos', async () => {
        await emails.sendVerificationEmail('uno@test.com', 't');
        mockSendMail.mockRejectedValue(new Error('x'));
        await emails.sendRewardReminderEmail('dos@test.com', 'Café', 'Pan').catch(() => undefined);

        const all = await admin('get', '/emails');
        expect(all.body).toMatchObject({ total: 2, page: 1 });
        expect(all.body.items[0]).toEqual({
            id: expect.any(String), createdAt: expect.any(String), type: 'reward_reminder', recipient: 'dos@test.com',
            accountType: 'customer', accountId: null, result: 'failed', errorCode: 'UNKNOWN',
        });
        expect((await admin('get', '/emails?q=UNO')).body.items.map((e: any) => e.recipient)).toEqual(['uno@test.com']);
        expect((await admin('get', '/emails?result=failed')).body.total).toBe(1);
        expect((await admin('get', '/emails?result=otro')).status).toBe(400);
    });
});

describe('historial de notificaciones', () => {
    const withRewards = async (count: number) => {
        const business = await BusinessModel.create({ username: 'Café Luna', email: 'cafe@test.com', passHash: 'x' });
        await RewardModel.create({
            systemId: new mongoose.Types.ObjectId(), businessId: business._id, name: 'Pan', description: 'Pan', rewardType: 'free_product', rewardValue: 1, pointsRequired: 10, isActive: true,
        });
        for (let i = 0; i < count; i++) {
            const user = await customer(i, { fcmToken: `token-${i}` });
            await UserPointsModel.create({ userId: user._id, businessPoints: [{ businessId: business._id, points: 50, stamps: 0, lastVisit: new Date() }] });
        }
        return business;
    };

    it('el envío diario a todos guarda el mensaje y sus totales', async () => {
        await customer(1, { fcmToken: 'token-1' });
        await customer(2, { fcmToken: 'token-2' });
        mockMulticast.mockResolvedValue({ successCount: 1, failureCount: 1 });
        await runEngagementBatch();

        const { body } = await admin('get', '/pushes');
        expect(body.items).toEqual([{
            id: expect.any(String), createdAt: expect.any(String), type: 'engagement', title: expect.any(String), body: expect.any(String),
            businessId: null, businessName: null, accepted: 1, failed: 1,
        }]);
        expect(JSON.stringify(await PushLogModel.find().lean())).not.toContain('token-');
    });

    it('los avisos de recompensas suman lo aceptado y lo fallido en un registro', async () => {
        await withRewards(3);
        mockPush.mockResolvedValueOnce('ok').mockRejectedValueOnce(new Error('token vencido')).mockResolvedValueOnce('ok');
        expect(await runNotificationBatch()).toEqual({ processed: 3, sent: 3 });

        expect((await admin('get', '/pushes')).body.items).toMatchObject([{ type: 'rewards', title: null, businessId: null, accepted: 2, failed: 1 }]);
        expect(await EmailLogModel.countDocuments({ type: 'rewards_summary', result: 'accepted' })).toBe(3);
    });

    it('si lo pidió un negocio, dice cuál; si no sale nada, no deja registro', async () => {
        const business = await withRewards(1);
        expect(await notifyBusinessUsers(business.id)).toEqual({ processed: 1, sent: 1 });
        // Dentro de los 3 días de espera ya no se avisa
        expect(await notifyBusinessUsers(business.id)).toEqual({ processed: 1, sent: 0 });
        expect((await admin('get', '/pushes')).body.items).toMatchObject([{ businessId: business.id, businessName: 'Café Luna', accepted: 1, failed: 0 }]);
    });
});

describe('tarjeta del inicio', () => {
    it('una tarjeta creada en el panel aparece en la app, solo con lo necesario', async () => {
        expect(await visible()).toBeNull();
        const res = await create();
        expect(res.status).toBe(201);
        expect(res.body.card).toMatchObject({ title: 'Promo de fin de año', state: 'visible' });
        expect(await visible()).toEqual({
            id: res.body.card.id, title: 'Promo de fin de año', text: 'Dobles puntos', imageUrl: null,
            button: { label: 'Ver más', url: 'https://rewardshub.com.mx/promo' }, endsAt: `${addDays(TODAY, 3)}T06:00:00.000Z`,
        });
    });

    it('se ve desde su primer día hasta el final del último, hora de México', async () => {
        await create({ startDay: '2030-05-10', endDay: '2030-05-11' });
        const at = async (iso: string) => {
            // Solo la fecha: Mongo y supertest necesitan sus temporizadores
            jest.useFakeTimers({
                now: new Date(iso),
                doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance', 'queueMicrotask'],
            });
            const card = await visible();
            jest.useRealTimers();
            return card !== null;
        };
        expect(await visible()).toBeNull();
        expect(await at('2030-05-10T05:59:59Z')).toBe(false);
        expect(await at('2030-05-10T06:00:00Z')).toBe(true);
        expect(await at('2030-05-12T05:59:59Z')).toBe(true);
        expect(await at('2030-05-12T06:00:00Z')).toBe(false);
    });

    it('respeta la plataforma, y quitarla surte efecto de inmediato', async () => {
        const { body } = await create({ platforms: ['android'] });
        expect(await visible('ios')).toBeNull();
        expect(await visible('android')).not.toBeNull();

        const off = await admin('patch', `/cards/${body.card.id}`).send({ isActive: false });
        expect(off.body.card).toMatchObject({ state: 'off', title: 'Promo de fin de año' });
        expect(await visible('android')).toBeNull();
        expect((await request(app).get('/home-card')).status).toBe(400);
    });

    it.each([
        ['http', { buttonUrl: 'http://rewardshub.com.mx' }],
        ['javascript', { buttonUrl: 'javascript:alert(1)' }],
        ['un usuario en la dirección', { buttonUrl: 'https://rewardshub.com.mx@malo.com' }],
        ['imagen sin https', { imageUrl: 'http://x.com/a.jpg' }],
        ['botón sin enlace', { buttonUrl: null }],
        ['enlace sin botón', { buttonLabel: '' }],
        ['sin título', { title: ' ' }],
        ['sin plataformas', { platforms: [] }],
        ['fechas al revés', { endDay: addDays(TODAY, -1) }],
        ['ya terminada', { startDay: '2020-01-01', endDay: '2020-01-02' }],
        ['fecha imposible', { endDay: '2030-02-31' }],
        ['campo desconocido', { html: '<b>' }],
    ])('rechaza %s', async (_name, extra) => {
        const res = await create(extra);
        expect(res.status).toBe(400);
        expect(res.body.message).toEqual(expect.any(String));
        expect(await HomeCardModel.countDocuments()).toBe(0);
        expect(await PlatformAuditLogModel.countDocuments()).toBe(0);
    });

    it('hay un solo espacio: no se publican dos en las mismas fechas y plataforma', async () => {
        await create({ platforms: ['ios'] });
        const second = await create({ title: 'Otra', startDay: addDays(TODAY, 2), endDay: addDays(TODAY, 5) });
        expect(second.status).toBe(409);
        expect(second.body.message).toContain('Promo de fin de año');

        expect((await create({ title: 'Android', platforms: ['android'] })).status).toBe(201);
        expect((await create({ title: 'Después', startDay: addDays(TODAY, 3), endDay: addDays(TODAY, 5) })).status).toBe(201);
        const draft = await create({ title: 'Borrador', isActive: false });
        expect(draft.status).toBe(201);
        expect((await admin('patch', `/cards/${draft.body.card.id}`).send({ isActive: true })).status).toBe(409);
    });

    it('cada cambio queda en el registro con el título', async () => {
        const { body } = await create();
        await admin('patch', `/cards/${body.card.id}`).send({ title: 'Nuevo título' });
        expect((await admin('get', '/audit')).body.items).toMatchObject([
            { action: 'card.update', targetName: 'Nuevo título', changes: [{ field: 'title', before: 'Promo de fin de año', after: 'Nuevo título' }] },
            { action: 'card.create', targetName: 'Nuevo título' },
        ]);
        expect((await admin('patch', '/cards/000000000000000000000000').send({ title: 'X' })).status).toBe(404);
        expect((await admin('patch', '/cards/x').send({ title: 'X' })).status).toBe(404);
    });

    it('recorta la imagen, le quita los datos ocultos y la sube', async () => {
        const photo = await sharp({ create: { width: 900, height: 1600, channels: 3, background: '#c33' } })
            .withExif({ IFD0: { Copyright: 'UBICACION' } }).jpeg().toBuffer();
        const res = await admin('post', '/cards/image').attach('image', photo, 'foto.jpg');
        expect(res.status).toBe(201);
        expect(res.body.imageUrl).toMatch(/^https:\/\/rewards-hub-app\.s3\.amazonaws\.com\/logos\/home-cards\/[0-9a-f]+\.jpg$/);

        const { Body, ContentType } = mockS3.mock.calls[0][0];
        expect(ContentType).toBe('image/jpeg');
        expect(await sharp(Body).metadata()).toMatchObject({ width: 1200, height: 600, format: 'jpeg' });
        expect(photo.includes('UBICACION')).toBe(true);
        expect(Body.includes('UBICACION')).toBe(false);
    });

    it.each([
        ['texto con extensión de imagen', Buffer.from('hola'), 'a.jpg'],
        ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'), 'a.svg'],
        ['más de 5 MB', Buffer.alloc(5 * 1024 * 1024 + 1), 'a.jpg'],
    ])('no sube %s', async (_name, file, name) => {
        expect((await admin('post', '/cards/image').attach('image', file, name)).status).toBe(400);
        expect(mockS3).not.toHaveBeenCalled();
    });
});

it.each([
    ['get', '/emails'], ['get', '/pushes'], ['get', '/cards'], ['post', '/cards'], ['patch', '/cards/x'], ['post', '/cards/image'],
] as const)('%s %s exige al administrador', async (method, path) => {
    expect((await request(app)[method](`/platform-admin${path}`)).status).toBe(401);
    process.env.PLATFORM_ADMIN_UIDS = '';
    expect((await admin(method, path)).status).toBe(403);
});
