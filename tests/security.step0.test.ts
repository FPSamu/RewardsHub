/**
 * Huecos de seguridad cerrados en la API 1.0.1:
 *
 * - Ninguna respuesta contiene passHash ni branchPassHash.
 * - Los endpoints internos rechazan todo si ADMIN_SECRET no está configurado.
 * - El plan de por vida no tiene código por defecto y el checkout también lo exige.
 * - GET /auth/:id exige sesión de un negocio del que la persona es cliente.
 * - Recuperar contraseña y verificar correo solo aceptan texto, no objetos.
 * - /anna/api ya no existe.
 *
 * Arranca su propio MongoDB en memoria. Correo, Firebase, Stripe y los envíos
 * masivos están simulados: aquí nunca se manda nada.
 */
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { JWT_SECRET } from '../src/config/jwtSecret';
import { BusinessModel } from '../src/models/business.model';
import { SubscriptionModel } from '../src/models/subscription.model';
import { TransactionModel } from '../src/models/transaction.model';
import { UserModel } from '../src/models/user.model';
import { UserPointsModel } from '../src/models/userPoints.model';
import * as authService from '../src/services/auth.service';
import * as stripeService from '../src/services/stripe.service';
import { sendAdminPinEmail } from '../src/services/email.service';
import { runEngagementBatch, runNotificationBatch } from '../src/services/notification.service';
import { fakeIdToken } from './helpers/fakeFirebase';

jest.mock('stripe', () => jest.fn().mockImplementation(() => ({})));
jest.mock('../src/services/firebase.service', () => require('./helpers/fakeFirebase').firebaseMock);
jest.mock('../src/services/email.service');
jest.mock('../src/services/notification.service');

const OWNER_PASSWORD = 'clave-del-dueno';
const BRANCH_PASSWORD = 'clave-de-sucursal';

let mongod: MongoMemoryServer;
let hashes: { owner: string; branch: string };

beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri(), { dbName: 'security-step0-test' });
    hashes = { owner: await bcrypt.hash(OWNER_PASSWORD, 4), branch: await bcrypt.hash(BRANCH_PASSWORD, 4) };
}, 120_000);

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(() => {
    delete process.env.ADMIN_SECRET;
    delete process.env.LIFETIME_ACCESS_CODE;
    jest.mocked(sendAdminPinEmail).mockReset();
    jest.mocked(runNotificationBatch).mockReset().mockResolvedValue({} as any);
    jest.mocked(runEngagementBatch).mockReset().mockResolvedValue({} as any);
});

afterEach(() => Promise.all(
    [BusinessModel, SubscriptionModel, TransactionModel, UserModel, UserPointsModel]
        .map((m) => (m as mongoose.Model<any>).deleteMany({}))
));

const seedBusiness = (extra: Record<string, unknown> = {}) => BusinessModel.create({
    username: 'Café',
    email: `cafe-${new Types.ObjectId()}@test.com`,
    passHash: hashes.owner,
    branchPassHash: hashes.branch,
    adminPinHash: 'hash-del-pin',
    isVerified: true,
    status: 'active',
    locations: [{ name: 'Centro', address: 'Calle 1', latitude: 20.66, longitude: -103.35, isMain: true }],
    ...extra,
});

const seedUser = () => UserModel.create({
    username: 'cliente', email: `u-${new Types.ObjectId()}@test.com`, passHash: hashes.owner,
});

const bearer = (id: string, role: 'user' | 'business') => `Bearer ${authService.issueAccessToken(id, role)}`;

/** Ni las llaves ni los valores de los hashes aparecen en ningún nivel. */
const expectNoHashes = (res: request.Response) => {
    expect(res.text).not.toMatch(/passHash|branchPassHash/i);
    expect(res.text).not.toContain(hashes.owner);
    expect(res.text).not.toContain(hashes.branch);
};

describe('las respuestas no contienen hashes', () => {
    it('GET /business/all solo trae id, nombre, logo y sucursales', async () => {
        await seedBusiness({ logoUrl: 'https://x.test/logo.png' });
        const res = await request(app).get('/business/all');
        expect(res.status).toBe(200);
        expect(res.body.count).toBe(1);
        expect(Object.keys(res.body.businesses[0]).sort()).toEqual(['id', 'locations', 'logoUrl', 'username']);
        expectNoHashes(res);
    });

    it('GET /business/all con coordenadas', async () => {
        await seedBusiness();
        const res = await request(app).get('/business/all').query({ latitude: 20.66, longitude: -103.35 });
        expect(res.body.count).toBe(1);
        expectNoHashes(res);
    });

    it('GET /business/:id no trae hashes ni el correo', async () => {
        const biz = await seedBusiness();
        const res = await request(app).get(`/business/${biz.id}`);
        expect(res.status).toBe(200);
        expect(res.body.username).toBe('Café');
        expect(res.body).not.toHaveProperty('email');
        expect(res.text).not.toContain(biz.email);
        expectNoHashes(res);
    });

    it('crear, editar y quitar sucursal', async () => {
        const biz = await seedBusiness();
        const auth = bearer(biz.id, 'business');

        const added = await request(app).post('/business/locations').set('Authorization', auth)
            .send({ address: 'Calle 2', name: 'Norte', latitude: 20.7, longitude: -103.4 });
        expect(added.status).toBe(200);
        expect(added.body.locations).toHaveLength(2);
        expect(added.body.hasBranchPassword).toBe(true);
        expectNoHashes(added);

        const locationId = added.body.locations[1]._id;
        const updated = await request(app).put(`/business/locations/${locationId}`).set('Authorization', auth)
            .send({ name: 'Norte 2' });
        expect(updated.status).toBe(200);
        expect(updated.body.locations[1].name).toBe('Norte 2');
        expectNoHashes(updated);

        const removed = await request(app).delete(`/business/locations/${locationId}`).set('Authorization', auth);
        expect(removed.status).toBe(200);
        expect(removed.body.locations).toHaveLength(1);
        expectNoHashes(removed);
    });

    it('/business/me (GET y PUT) y /auth/me', async () => {
        const [biz, user] = [await seedBusiness(), await seedUser()];
        const auth = bearer(biz.id, 'business');
        const pinToken = jwt.sign({ sub: biz.id, type: 'admin_pin' }, JWT_SECRET, { expiresIn: '5m' });

        for (const res of [
            await request(app).get('/business/me').set('Authorization', auth),
            await request(app).put('/business/me').set('Authorization', auth).set('x-admin-token', pinToken).send({ name: 'Otro' }),
            await request(app).get('/auth/me').set('Authorization', bearer(user.id, 'user')),
            await request(app).put('/auth/me').set('Authorization', bearer(user.id, 'user')).send({ username: 'otro' }),
        ]) {
            expect(res.status).toBe(200);
            expectNoHashes(res);
        }
    });

    it('registro y login, de cliente y de negocio', async () => {
        for (const role of ['user', 'business']) {
            const idToken = fakeIdToken(`uid-${role}`, `${role}@test.com`, 'Nombre');
            const registered = await request(app).post('/auth/register').send({ idToken, role });
            const loggedIn = await request(app).post('/auth/login').send({ idToken });
            expect([registered.status, loggedIn.status]).toEqual([201, 200]);
            expectNoHashes(registered);
            expectNoHashes(loggedIn);
        }
    });

    it('serializar un documento completo tampoco los expone', async () => {
        const json = JSON.stringify([await seedBusiness(), await seedUser()]);
        expect(json).not.toMatch(/passHash|branchPassHash/i);
    });
});

describe('POST /auth/cashier-login sigue funcionando sin hashes en el DTO', () => {
    const login = (email: unknown, password: unknown) => request(app).post('/auth/cashier-login').send({ email, password });

    it('acepta la contraseña de sucursal y rechaza las demás', async () => {
        const biz = await seedBusiness({ googleUid: 'uid-1' });
        const ok = await login(biz.email.toUpperCase(), BRANCH_PASSWORD);
        expect(ok.status).toBe(200);
        expect(ok.body.role).toBe('business');
        expect(ok.body.user.id).toBe(biz.id);
        expectNoHashes(ok);

        expect((await login(biz.email, OWNER_PASSWORD)).status).toBe(401);
        expect((await login('nadie@test.com', BRANCH_PASSWORD)).status).toBe(401);
    });

    it('cuenta de email/contraseña sin contraseña de sucursal: usa la del dueño', async () => {
        const biz = await seedBusiness({ branchPassHash: undefined });
        expect((await login(biz.email, OWNER_PASSWORD)).status).toBe(200);
    });

    it('cuenta de Google sin contraseña de sucursal: 403 NO_BRANCH_PASSWORD', async () => {
        const biz = await seedBusiness({ branchPassHash: undefined, googleUid: 'uid-2' });
        const res = await login(biz.email, OWNER_PASSWORD);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('NO_BRANCH_PASSWORD');
    });

    it('un objeto en lugar de texto responde 400', async () => {
        expect((await login({}, 'x')).status).toBe(400);
        expect((await login('a@test.com', { a: 1 })).status).toBe(400);
    });
});

describe.each([
    '/notifications/run-batch',
    '/notifications/run-engagement',
    '/business/admin-pin/generate',
])('POST %s exige ADMIN_SECRET', (path) => {
    const expectNothingRan = async (businessId: string) => {
        expect(runNotificationBatch).not.toHaveBeenCalled();
        expect(runEngagementBatch).not.toHaveBeenCalled();
        expect(sendAdminPinEmail).not.toHaveBeenCalled();
        expect((await BusinessModel.findById(businessId).lean())!.adminPinHash).toBe('hash-del-pin');
    };

    it.each([undefined, ''])('variable sin configurar (%p): 403 con cualquier header', async (value) => {
        if (value !== undefined) process.env.ADMIN_SECRET = value;
        const biz = await seedBusiness();
        for (const header of [undefined, '', 'undefined', 'algo']) {
            const req = request(app).post(path);
            if (header !== undefined) req.set('x-admin-secret', header);
            expect((await req.send({ businessId: biz.id })).status).toBe(403);
        }
        await expectNothingRan(biz.id);
    });

    it('403 sin header o con un secreto incorrecto', async () => {
        process.env.ADMIN_SECRET = 'correcto';
        const biz = await seedBusiness();
        expect((await request(app).post(path).send({ businessId: biz.id })).status).toBe(403);
        expect((await request(app).post(path).set('x-admin-secret', 'correcta').send({ businessId: biz.id })).status).toBe(403);
        await expectNothingRan(biz.id);
    });

    it('200 con el secreto correcto', async () => {
        process.env.ADMIN_SECRET = 'correcto';
        const biz = await seedBusiness();
        expect((await request(app).post(path).set('x-admin-secret', 'correcto').send({ businessId: biz.id })).status).toBe(200);
    });
});

describe('POST /business/admin-pin/generate', () => {
    const generate = (businessId: unknown) =>
        request(app).post('/business/admin-pin/generate').set('x-admin-secret', 's').send({ businessId });

    beforeEach(() => { process.env.ADMIN_SECRET = 's'; });

    it('guarda el hash del mismo PIN que manda por correo', async () => {
        const biz = await seedBusiness();
        expect((await generate(biz.id)).status).toBe(200);
        const pin = jest.mocked(sendAdminPinEmail).mock.calls[0][2];
        expect(pin).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
        const doc = await BusinessModel.findById(biz.id).lean();
        expect(await bcrypt.compare(pin, doc!.adminPinHash!)).toBe(true);
        expect(doc!.isAdminPinTemporary).toBe(true);
    });

    it('businessId inválido → 400, inexistente → 404', async () => {
        expect((await generate('no-es-un-id')).status).toBe(400);
        expect((await generate({ $ne: null })).status).toBe(400);
        expect((await generate(String(new Types.ObjectId()))).status).toBe(404);
    });

    it('si falla el correo: 500 y el PIN anterior sigue valiendo', async () => {
        jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
        jest.mocked(sendAdminPinEmail).mockRejectedValueOnce(new Error('smtp'));
        const biz = await seedBusiness();
        expect((await generate(biz.id)).status).toBe(500);
        expect((await BusinessModel.findById(biz.id).lean())!.adminPinHash).toBe('hash-del-pin');
    });
});

describe('POST /subscription/activate-lifetime', () => {
    const activate = async (code?: unknown) => {
        const biz = await seedBusiness();
        await SubscriptionModel.create({ businessId: biz._id, stripeCustomerId: `cus_${biz.id}`, planType: 'monthly', membershipStatus: 'none' });
        return request(app).post('/subscription/activate-lifetime').set('Authorization', bearer(biz.id, 'business')).send({ code });
    };

    it('sin LIFETIME_ACCESS_CODE ningún código sirve, tampoco el antiguo', async () => {
        for (const code of ['LIFETIME2025', '', undefined, 'undefined']) {
            expect((await activate(code)).status).toBe(400);
        }
        expect(await SubscriptionModel.countDocuments({ membershipStatus: 'lifetime' })).toBe(0);
    });

    it('con la variable, solo sirve el código configurado', async () => {
        process.env.LIFETIME_ACCESS_CODE = 'nuevo-codigo';
        expect((await activate('LIFETIME2025')).status).toBe(400);
        expect((await activate('nuevo-codigo')).status).toBe(200);
        expect(await SubscriptionModel.countDocuments({ membershipStatus: 'lifetime' })).toBe(1);
    });
});

describe('POST /subscription/checkout', () => {
    let createSession: jest.SpyInstance;
    let createCustomer: jest.SpyInstance;

    beforeEach(() => {
        createSession = jest.spyOn(stripeService, 'createCheckoutSession')
            .mockResolvedValue({ id: 'cs_1', url: 'https://stripe.test/cs_1' } as any);
        createCustomer = jest.spyOn(stripeService, 'createCustomer').mockResolvedValue('cus_1');
    });
    afterEach(() => {
        createSession.mockRestore();
        createCustomer.mockRestore();
    });

    const checkout = async (body: Record<string, unknown>) => {
        const biz = await seedBusiness();
        return request(app).post('/subscription/checkout').set('Authorization', bearer(biz.id, 'business')).send(body);
    };

    it.each(['planType', 'plan'])('de por vida (%s) sin código válido: 400 y no toca Stripe', async (field) => {
        const body = { [field]: 'lifetime_access' };
        expect((await checkout(body)).status).toBe(400); // variable sin configurar
        expect((await checkout({ ...body, code: 'LIFETIME2025' })).status).toBe(400);

        process.env.LIFETIME_ACCESS_CODE = 'nuevo-codigo';
        for (const code of [undefined, '', 'FREE4LIFE', { $ne: null }]) {
            expect((await checkout({ ...body, code })).status).toBe(400);
        }
        expect(createSession).not.toHaveBeenCalled();
        expect(createCustomer).not.toHaveBeenCalled();
        expect(await SubscriptionModel.countDocuments()).toBe(0);
    });

    it('de por vida con el código correcto abre el checkout', async () => {
        process.env.LIFETIME_ACCESS_CODE = 'nuevo-codigo';
        const res = await checkout({ planType: 'lifetime_access', code: 'nuevo-codigo' });
        expect(res.status).toBe(200);
        expect(createSession.mock.calls[0][2]).toBe('lifetime_access');
    });

    it.each(['monthly', 'yearly'])('%s sigue sin pedir código', async (planType) => {
        const res = await checkout({ planType });
        expect(res.status).toBe(200);
        expect(res.body.url).toBe('https://stripe.test/cs_1');
    });
});

describe('GET /auth/:id', () => {
    const lookup = (id: string, auth?: string) => {
        const req = request(app).get(`/auth/${id}`);
        return auth ? req.set('Authorization', auth) : req;
    };
    const givePoints = (userId: unknown, businessId: unknown) => UserPointsModel.collection.insertOne({
        userId, businessPoints: [{ businessId, points: 5, stamps: 0, lastVisit: new Date(), rewardSystems: [] }],
    } as any);

    it('401 sin sesión y con sesión de cliente, aunque sea la propia', async () => {
        const user = await seedUser();
        expect((await lookup(user.id)).status).toBe(401);
        expect((await lookup(user.id, bearer(user.id, 'user'))).status).toBe(401);
    });

    it('el negocio ve a su cliente, con la misma forma de siempre', async () => {
        const [user, biz] = [await seedUser(), await seedBusiness()];
        await givePoints(user._id, biz._id);
        const res = await lookup(user.id, bearer(biz.id, 'business'));
        expect(res.status).toBe(200);
        expect(Object.keys(res.body).sort()).toEqual(['createdAt', 'email', 'id', 'username']);
        expectNoHashes(res);
    });

    it('también si solo hay una transacción (últimos movimientos del dashboard)', async () => {
        const [user, biz] = [await seedUser(), await seedBusiness()];
        await TransactionModel.collection.insertOne({ userId: user._id, businessId: biz._id, type: 'add', items: [], createdAt: new Date() } as any);
        expect((await lookup(user.id, bearer(biz.id, 'business'))).status).toBe(200);
    });

    it('404 para clientes de otro negocio, ids inexistentes e inválidos', async () => {
        const [user, biz, other] = [await seedUser(), await seedBusiness(), await seedBusiness()];
        await givePoints(user._id, other._id);
        const auth = bearer(biz.id, 'business');
        expect((await lookup(user.id, auth)).status).toBe(404);
        expect((await lookup(String(new Types.ObjectId()), auth)).status).toBe(404);
        expect((await lookup('no-es-un-id', auth)).status).toBe(404);
    });
});

describe.each(['/auth', '/business'])('%s: recuperar contraseña y verificar correo', (base) => {
    const seed = (): Promise<any> => (base === '/auth' ? seedUser() : seedBusiness());
    const model: mongoose.Model<any> = base === '/auth' ? UserModel : BusinessModel;
    const read = (id: unknown): Promise<any> => model.findById(id).lean().exec();

    it.each([[{ $ne: null }], [{ $gt: '' }], [['a']], [1]])('reset-password con token %j: 400 y no cambia nada', async (token) => {
        const doc = await seed();
        await model.updateOne({ _id: doc._id }, { resetPasswordToken: 'real', resetPasswordExpires: new Date(Date.now() + 60_000) });
        expect((await request(app).post(`${base}/reset-password`).send({ token, password: 'otra-clave' })).status).toBe(400);
        expect((await read(doc._id)).passHash).toBe(hashes.owner);
    });

    it('reset-password con una contraseña que no es texto: 400', async () => {
        expect((await request(app).post(`${base}/reset-password`).send({ token: 'real', password: { a: 1 } })).status).toBe(400);
    });

    it('forgot-password con un correo que no es texto: 400', async () => {
        expect((await request(app).post(`${base}/forgot-password`).send({ email: { a: 1 } })).status).toBe(400);
    });

    it('el flujo normal sigue funcionando', async () => {
        const doc = await seed();
        expect((await request(app).post(`${base}/forgot-password`).send({ email: doc.email })).status).toBe(200);
        const { resetPasswordToken: token } = await read(doc._id);
        expect((await request(app).post(`${base}/reset-password`).send({ token, password: 'clave-nueva' })).status).toBe(200);
        expect(await bcrypt.compare('clave-nueva', (await read(doc._id)).passHash)).toBe(true);
    });

    it('verify-email con un operador en la URL: 400 y no verifica a nadie', async () => {
        const doc = await seed();
        await model.updateOne({ _id: doc._id }, { isVerified: false, verificationToken: 'real' });
        expect((await request(app).get(`${base}/verify-email?token[$ne]=x`)).status).toBe(400);
        expect((await read(doc._id)).isVerified).toBe(false);
        expect((await request(app).get(`${base}/verify-email?token=real`)).status).toBe(200);
    });
});

describe('/anna/api', () => {
    it('ya no existe', async () => {
        expect((await request(app).get('/anna/api/invites')).status).toBe(404);
        expect((await request(app).post('/anna/api/invites').send({ name: 'a', email: 'a@test.com' })).status).toBe(404);
    });
});
