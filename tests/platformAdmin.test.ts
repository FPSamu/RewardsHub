/**
 * Acceso al panel de la plataforma y administración de funciones.
 *
 * Se simula firebase-admin (no nuestro servicio), para probar también que se
 * pide la comprobación de sesiones revocadas. Usa un replica set en memoria
 * porque cada cambio y su registro van en una transacción.
 */
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../src/app';
import { createPlatformAdminLimiter } from '../src/middleware/platformAdmin.middleware';
import { BusinessModel } from '../src/models/business.model';
import { FeatureFlagModel } from '../src/models/featureFlag.model';
import { PlatformAuditLogModel } from '../src/models/platformAuditLog.model';
import { UserModel } from '../src/models/user.model';
import * as authService from '../src/services/auth.service';
import { getFlags, isFlagEnabled, resetFlagCache } from '../src/services/featureFlag.service';
import { runEngagementBatch } from '../src/services/notification.service';

const mockVerify = jest.fn();
const mockMulticast = jest.fn();
jest.mock('firebase-admin', () => ({
    __esModule: true,
    default: {
        initializeApp: jest.fn(),
        credential: { cert: jest.fn() },
        auth: () => ({ verifyIdToken: mockVerify }),
        messaging: () => ({ sendEachForMulticast: mockMulticast }),
    },
}));
jest.mock('stripe', () => jest.fn().mockImplementation(() => ({})));
jest.mock('../src/services/email.service');

const ADMIN = 'uid-admin';
let mongod: MongoMemoryReplSet;

const claims = (extra: Record<string, unknown> = {}) => ({
    uid: ADMIN, email: 'dueno@test.com', email_verified: true,
    auth_time: Math.floor(Date.now() / 1000) - 60, firebase: { sign_in_provider: 'google.com' }, ...extra,
});
const firebaseError = (code: string) => Object.assign(new Error(code), { errorInfo: { code } });

const admin = (method: 'get' | 'post' | 'patch', path: string) =>
    request(app)[method](`/platform-admin${path}`).set('Authorization', 'Bearer token-google');
const session = (id: unknown, role: 'user' | 'business') => `Bearer ${authService.issueAccessToken(String(id), role)}`;
const seedUser = (name: string, extra = {}) => UserModel.create({ username: name, email: `${name}@test.com`, passHash: 'x', ...extra });
const appFlags = (auth?: string, query: Record<string, string> = { app: 'client_app', platform: 'ios', version: '1.2.3' }) => {
    const req = request(app).get('/flags').query(query);
    return auth ? req.set('Authorization', auth) : req;
};

beforeAll(async () => {
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'platform-admin-test' });
    await Promise.all([FeatureFlagModel.init(), PlatformAuditLogModel.init(), UserModel.init(), BusinessModel.init()]);
}, 120_000);

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(async () => {
    process.env.PLATFORM_ADMIN_UIDS = `otro-uid, ${ADMIN}`;
    mockVerify.mockReset().mockImplementation(async () => claims());
    mockMulticast.mockReset().mockImplementation(async ({ tokens }) => ({ successCount: tokens.length, failureCount: 0 }));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await Promise.all([FeatureFlagModel, PlatformAuditLogModel, UserModel, BusinessModel].map((m) => (m as mongoose.Model<any>).deleteMany({})));
    resetFlagCache();
});

afterEach(() => jest.restoreAllMocks());

describe('acceso', () => {
    it('la cuenta de Google del administrador entra', async () => {
        const res = await admin('get', '/session').set('X-Forwarded-For', '1.1.1.1, 2.2.2.2');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ uid: ADMIN, forwardedFor: ['1.1.1.1', '2.2.2.2'] });
        expect(res.body.ip).not.toBe('1.1.1.1'); // sin TRUST_PROXY_HOPS no se cree el header
        expect(res.headers['cache-control']).toBe('no-store');
        expect(mockVerify).toHaveBeenCalledWith('token-google', true);
    });

    it('sin token: 401 y no se consulta a Firebase', async () => {
        expect((await request(app).get('/platform-admin/flags')).status).toBe(401);
        expect(mockVerify).not.toHaveBeenCalled();
    });

    it.each(['auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/argument-error'])('%s: 401', async (code) => {
        mockVerify.mockRejectedValue(firebaseError(code));
        expect((await admin('get', '/flags')).status).toBe(401);
    });

    it.each([
        ['otra cuenta', { uid: 'uid-ajeno' }],
        ['entró con contraseña', { firebase: { sign_in_provider: 'password' } }],
        ['correo sin verificar', { email_verified: false }],
        ['sin dato de verificación', { email_verified: undefined }],
    ])('%s: 403, y se registra el uid sin el correo', async (_name, extra) => {
        mockVerify.mockResolvedValue(claims(extra));
        const res = await admin('get', '/flags');
        expect(res.status).toBe(403);
        expect(res.body.message.toLowerCase()).not.toContain('pin');
        const logged = JSON.stringify((console.warn as jest.Mock).mock.calls);
        expect(logged).toContain(claims(extra).uid);
        expect(logged).not.toContain('dueno@test.com');
    });

    it.each([undefined, '', ' , '])('con PLATFORM_ADMIN_UIDS = %j no entra nadie', async (value) => {
        if (value === undefined) delete process.env.PLATFORM_ADMIN_UIDS;
        else process.env.PLATFORM_ADMIN_UIDS = value;
        expect((await admin('get', '/flags')).status).toBe(403);
    });

    it('una sesión de más de 12 horas pide entrar de nuevo', async () => {
        const ago = (hours: number) => Math.floor(Date.now() / 1000 - hours * 3600);
        mockVerify.mockResolvedValue(claims({ auth_time: ago(12.01) }));
        expect((await admin('get', '/flags')).status).toBe(401);
        mockVerify.mockResolvedValue(claims({ auth_time: ago(11.9) }));
        expect((await admin('get', '/flags')).status).toBe(200);
    });

    it('la sesión de un negocio o cliente no sirve', async () => {
        mockVerify.mockRejectedValue(firebaseError('auth/argument-error'));
        const res = await request(app).get('/platform-admin/flags').set('Authorization', session('a'.repeat(24), 'business'));
        expect(res.status).toBe(401);
    });

    it('limita las solicitudes', async () => {
        const mini = express();
        mini.use(createPlatformAdminLimiter(2), (_req, res) => res.json({}));
        const codes = [];
        for (let i = 0; i < 3; i++) codes.push((await request(mini).get('/')).status);
        expect(codes).toEqual([200, 200, 429]);
    });
});

describe('administrar funciones', () => {
    const nueva = { key: 'nueva_funcion', description: 'Algo nuevo', apps: ['client_app'] };

    it('lista las de fábrica aunque la colección esté vacía', async () => {
        const res = await admin('get', '/flags');
        expect(res.body.flags.map((f: any) => f.key)).toEqual(['business_campaigns', 'daily_engagement_push', 'notification_center']);
        expect(await FeatureFlagModel.countDocuments()).toBe(0);
    });

    it('crear: empieza apagada y queda en el registro', async () => {
        const res = await admin('post', '/flags').send({ ...nueva, reason: 'prueba' });
        expect(res.status).toBe(201);
        expect(res.body.flag).toMatchObject({ ...nueva, enabled: false, audience: 'everyone' });
        const [log] = await PlatformAuditLogModel.find().lean();
        expect(log).toMatchObject({
            adminUid: ADMIN, action: 'flag.create', targetType: 'featureFlag', targetId: 'nueva_funcion',
            reason: 'prueba', before: null, after: { enabled: false },
        });
        expect(log.ip).toBeTruthy();
        expect(log.createdAt).toBeInstanceOf(Date);
    });

    it('clave repetida, también una de fábrica: 409 sin registro', async () => {
        await admin('post', '/flags').send(nueva);
        expect((await admin('post', '/flags').send(nueva)).status).toBe(409);
        expect((await admin('post', '/flags').send({ ...nueva, key: 'business_campaigns' })).status).toBe(409);
        expect(await PlatformAuditLogModel.countDocuments()).toBe(1);
    });

    it('editar una de fábrica la guarda completa, con valores antes y después', async () => {
        const res = await admin('patch', '/flags/daily_engagement_push').send({ enabled: false });
        expect(res.status).toBe(200);
        expect(res.body.flag).toMatchObject({ enabled: false, apps: ['server'] });
        expect(await PlatformAuditLogModel.findOne().lean()).toMatchObject({ before: { enabled: true }, after: { enabled: false } });
        expect((await admin('get', '/flags')).body.flags.find((f: any) => f.key === 'daily_engagement_push').enabled).toBe(false);
    });

    it('editar una que no existe: 404', async () => {
        expect((await admin('patch', '/flags/no_existe').send({ enabled: true })).status).toBe(404);
        expect(await FeatureFlagModel.countDocuments()).toBe(0);
    });

    it.each([
        [{}], [[]], [{ key: 'otra' }], [{ enabled: 'true' }], [{ apps: [] }], [{ apps: ['tv'] }], [{ platforms: 'ios' }],
        [{ minVersion: '1.x' }], [{ minVersion: { $gt: '' } }], [{ audience: 'todos' }], [{ percentage: 10.5 }], [{ percentage: 101 }],
        [{ userIds: ['corto'] }], [{ userIds: [{ $ne: null }] }], [{ userIds: ['abcdefghijkl'] }], [{ reviewBy: '2026-02-31' }],
        [{ description: '  ' }], [{ inventado: 1 }], [{ enabled: true, reason: 5 }],
    ])('cambio no válido %j: 400 y nada cambia', async (body) => {
        const res = await admin('patch', '/flags/business_campaigns').send(body);
        expect(res.status).toBe(400);
        expect(res.body.message).toBeTruthy();
        expect(await FeatureFlagModel.countDocuments()).toBe(0);
        expect(await PlatformAuditLogModel.countDocuments()).toBe(0);
    });

    it('avisa si una cuenta elegida no existe', async () => {
        const id = 'c'.repeat(24);
        const res = await admin('patch', '/flags/business_campaigns').send({ businessIds: [id] });
        expect(res.status).toBe(400);
        expect(res.body.message).toContain(id);
    });

    it('si el registro falla, el cambio tampoco se guarda', async () => {
        jest.spyOn(PlatformAuditLogModel, 'create').mockRejectedValueOnce(new Error('sin espacio') as never);
        expect((await admin('patch', '/flags/business_campaigns').send({ enabled: true })).status).toBe(500);
        expect(await FeatureFlagModel.countDocuments()).toBe(0);
    });
});

describe('GET /flags', () => {
    it('sin sesión: solo llaves y booleanos de esa app', async () => {
        const res = await appFlags();
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ flags: { notification_center: false } });
    });

    it('selected para un cliente: verdadero para él y falso para los demás', async () => {
        const [ana, luis] = await Promise.all([seedUser('ana'), seedUser('luis')]);
        await admin('patch', '/flags/notification_center').send({ enabled: true, audience: 'selected', userIds: [ana.id] });
        const value = async (auth?: string) => (await appFlags(auth)).body.flags.notification_center;
        expect(await value(session(ana.id, 'user'))).toBe(true);
        expect(await value(session(luis.id, 'user'))).toBe(false);
        expect(await value(session(ana.id, 'business'))).toBe(false);
        expect(await value()).toBe(false);
        expect((await appFlags(session(ana.id, 'user'))).text).not.toContain(ana.id);
    });

    it('una sesión no válida responde 401 para que la app la renueve', async () => {
        expect((await appFlags('Bearer vencido')).status).toBe(401);
    });

    it.each([{}, { app: 'server' }, { app: 'tv' }])('app no válida %j: 400', async (query) => {
        expect((await appFlags(undefined, query as Record<string, string>)).status).toBe(400);
    });

    it('un cambio desde el panel se ve de inmediato', async () => {
        await appFlags();
        await admin('patch', '/flags/notification_center').send({ enabled: true });
        expect((await appFlags()).body.flags.notification_center).toBe(true);
    });
});

describe('memoria y fallos de la base de datos', () => {
    const breakDb = () => jest.spyOn(FeatureFlagModel, 'find').mockImplementation(() => { throw new Error('caída'); });

    it('no consulta de nuevo durante 30 segundos', async () => {
        const find = jest.spyOn(FeatureFlagModel, 'find');
        await Promise.all([getFlags(), getFlags()]);
        await getFlags();
        expect(find).toHaveBeenCalledTimes(1);
        const now = Date.now();
        jest.spyOn(Date, 'now').mockReturnValue(now + 31_000);
        await getFlags();
        expect(find).toHaveBeenCalledTimes(2);
    });

    it('si falla usa la última copia', async () => {
        await admin('patch', '/flags/business_campaigns').send({ enabled: true });
        expect(await isFlagEnabled('business_campaigns')).toBe(true);
        breakDb();
        const now = Date.now();
        jest.spyOn(Date, 'now').mockReturnValue(now + 31_000);
        expect(await isFlagEnabled('business_campaigns')).toBe(true);
    });

    it('si falla sin copia previa usa los valores de fábrica', async () => {
        breakDb();
        expect(await isFlagEnabled('daily_engagement_push')).toBe(true);
        expect(await isFlagEnabled('business_campaigns')).toBe(false);
        expect(await isFlagEnabled('no_existe')).toBe(false);
        expect((await appFlags()).status).toBe(200);
    });
});

describe('push diario', () => {
    beforeEach(() => Promise.all([seedUser('ana', { fcmToken: 't-ana' }), seedUser('luis', { fcmToken: 't-luis' }), seedUser('sin-token')]));

    it('por omisión se sigue enviando a todos', async () => {
        expect(await runEngagementBatch()).toEqual({ sent: 2, failed: 0 });
    });

    it('apagado no envía nada', async () => {
        await admin('patch', '/flags/daily_engagement_push').send({ enabled: false });
        expect(await runEngagementBatch()).toEqual({ sent: 0, failed: 0 });
        expect(mockMulticast).not.toHaveBeenCalled();
    });

    it('puede ir solo a unas cuentas', async () => {
        const ana = await UserModel.findOne({ username: 'ana' });
        await admin('patch', '/flags/daily_engagement_push').send({ audience: 'selected', userIds: [ana!.id] });
        await runEngagementBatch();
        expect(mockMulticast.mock.calls[0][0].tokens).toEqual(['t-ana']);
    });
});
