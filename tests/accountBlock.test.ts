/**
 * Bloqueo de cuentas desde el panel.
 *
 * Las apps ya instaladas dependen de los códigos exactos de "respuestas": un 401
 * las hace renovar la sesión y un 403 al renovar las regresa al inicio de sesión.
 */
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../src/app';
import { JWT_SECRET } from '../src/config/jwtSecret';
import { BusinessModel } from '../src/models/business.model';
import { ClientMembershipModel } from '../src/models/clientMembership.model';
import { FeatureFlagModel } from '../src/models/featureFlag.model';
import { MembershipPlanModel } from '../src/models/membershipPlan.model';
import { NotificationLogModel } from '../src/models/notificationLog.model';
import { PlatformAuditLogModel } from '../src/models/platformAuditLog.model';
import { RedemptionCodeModel } from '../src/models/redemptionCode.model';
import { RewardModel } from '../src/models/reward.model';
import { SubscriptionModel } from '../src/models/subscription.model';
import { SystemModel } from '../src/models/system.model';
import { TransactionModel } from '../src/models/transaction.model';
import { UserModel } from '../src/models/user.model';
import { UserPointsModel } from '../src/models/userPoints.model';
import * as authService from '../src/services/auth.service';
import { sendAdminPinEmail, sendEmail, sendRewardReminderEmail } from '../src/services/email.service';
import { resetFlagCache } from '../src/services/featureFlag.service';
import { runEngagementBatch, runNotificationBatch } from '../src/services/notification.service';
import { getUserPassData } from '../src/services/pass.service';
import { resetMetricsCache } from '../src/services/platformMetrics.service';
import { getMonthlyIncome, resetIncomeCache } from '../src/services/stripeIncome.service';

const mockMulticast = jest.fn();
const mockPush = jest.fn();
const mockUpdate = jest.fn();
const mockInvoices = jest.fn();
const mockList = jest.fn();
jest.mock('firebase-admin', () => ({
    __esModule: true,
    default: {
        initializeApp: jest.fn(),
        credential: { cert: jest.fn() },
        // 'admin' es el dueño de la plataforma; cualquier otro token es el correo de quien entra
        auth: () => ({
            verifyIdToken: async (token: string) => (token === 'admin'
                ? { uid: 'uid-admin', email_verified: true, auth_time: Date.now() / 1000 - 60, firebase: { sign_in_provider: 'google.com' } }
                : { uid: `uid-${token}`, email: token, name: 'X' }),
            getUsers: async () => ({ users: [], notFound: [] }),
        }),
        messaging: () => ({ sendEachForMulticast: mockMulticast, send: mockPush }),
    },
}));
jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
    subscriptions: {
        update: (...args: unknown[]) => mockUpdate(...args),
        list: () => ({ autoPagingToArray: () => mockList() }),
        retrieve: async () => ({ id: 'sub_1', status: 'active', trial_end: null, items: { data: [{}] } }),
    },
    invoices: { list: (...args: unknown[]) => mockInvoices(...args) },
    webhooks: { constructEvent: (body: Buffer) => JSON.parse(body.toString()) },
})));
jest.mock('../src/services/email.service');

const MODELS = [
    BusinessModel, ClientMembershipModel, FeatureFlagModel, MembershipPlanModel, NotificationLogModel, PlatformAuditLogModel,
    RedemptionCodeModel, RewardModel, SubscriptionModel, SystemModel, TransactionModel, UserModel, UserPointsModel,
] as unknown as mongoose.Model<any>[];
const REASON = 'MOTIVO-INTERNO';
type Role = 'user' | 'business';
type Kind = 'customer' | 'business';

let mongod: MongoMemoryReplSet;
let customer: { id: string; email: string; auth: string; refreshToken: string };
let business: typeof customer;
let points: string;

const session = async (model: mongoose.Model<any>, doc: any, role: Role) => {
    const { accessToken, refreshToken } = authService.issueTokenPair(doc.id, role);
    await authService.addRefreshToken(model, doc.id, refreshToken);
    return { id: doc.id as string, email: doc.email as string, auth: `Bearer ${accessToken}`, refreshToken };
};
const as = (who: { auth: string }, method: 'get' | 'post', path: string) => request(app)[method](path).set('Authorization', who.auth);
const admin = (method: 'get' | 'post', path: string) => as({ auth: 'Bearer admin' }, method, `/platform-admin${path}`);
const block = (type: Kind, id: string, body: object = {}) => admin('post', `/accounts/${type}/${id}/block`).send({ reason: REASON, ...body });
const unblock = (type: Kind, id: string) => admin('post', `/accounts/${type}/${id}/unblock`).send({ reason: 'Aclarado' });
const refresh = (refreshToken: string) => request(app).post('/auth/refresh').send({ refreshToken });
const actions = async () => (await PlatformAuditLogModel.find().sort({ _id: 1 }).lean()).map((l) => l.action);
const subscribe = (extra = {}) => SubscriptionModel.create({
    businessId: business.id, stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1',
    planType: 'monthly', membershipStatus: 'active', stripeStatus: 'active', ...extra,
});
const billingPause = async () => (await SubscriptionModel.findOne({ businessId: business.id }).lean())!.billingPause;
const balance = async () => (await UserPointsModel.findOne({ userId: customer.id }).lean())!.businessPoints[0].points;

const expectBlocked = (res: request.Response, status: number) => {
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ code: 'ACCOUNT_BLOCKED', message: 'Tu cuenta está suspendida. Escríbenos a ayuda@test.com.' });
};

beforeAll(async () => {
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'account-block-test' });
    await Promise.all(MODELS.map((m) => m.init().catch(() => undefined)));
}, 120_000);

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(async () => {
    process.env.PLATFORM_ADMIN_UIDS = 'uid-admin';
    process.env.SUPPORT_EMAIL = 'ayuda@test.com';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec';
    for (const level of ['log', 'warn', 'error'] as const) jest.spyOn(console, level).mockImplementation(() => undefined);
    [mockPush, mockUpdate].forEach((m) => m.mockReset().mockResolvedValue({}));
    mockMulticast.mockReset().mockImplementation(async ({ tokens }) => ({ successCount: tokens.length, failureCount: 0 }));
    mockInvoices.mockReset().mockResolvedValue({ data: [] });
    mockList.mockReset().mockResolvedValue([]);
    [sendAdminPinEmail, sendEmail, sendRewardReminderEmail].forEach((m) => jest.mocked(m).mockReset());
    await Promise.all(MODELS.map((m) => m.deleteMany({})));
    [resetMetricsCache, resetIncomeCache, resetFlagCache].forEach((reset) => reset());

    customer = await session(UserModel, await UserModel.create({
        username: 'Ana', email: 'ana@test.com', passHash: 'x', isVerified: true, fcmToken: 'push-ana',
    }), 'user');
    business = await session(BusinessModel, await BusinessModel.create({
        username: 'Café', email: 'cafe@test.com', passHash: 'x', googleUid: 'g', isVerified: true, status: 'active',
        branchPassHash: await bcrypt.hash('sucursal', 4),
        locations: [{ name: 'Centro', address: 'Calle 1', latitude: 19, longitude: -99, isMain: true }],
    }), 'business');
    const system = await SystemModel.create({
        businessId: business.id, type: 'points', name: 'Puntos', pointsConversion: { amount: 10, currency: 'MXN', points: 1 },
    });
    points = String(system._id);
    await RewardModel.create({
        businessId: business.id, systemId: points, name: 'Café gratis', description: 'x', rewardType: 'free_product', rewardValue: 'x', pointsRequired: 10,
    });
    await UserPointsModel.create({ userId: customer.id, businessPoints: [{ businessId: business.id, points: 50, stamps: 0, lastVisit: new Date() }] });
});

afterEach(() => jest.restoreAllMocks());

describe('respuestas a una cuenta bloqueada', () => {
    it('cualquier petición con sesión: 401 ACCOUNT_BLOCKED, aunque el token siga vigente', async () => {
        expect((await as(customer, 'get', '/user-points')).status).toBe(200);
        expect((await as(business, 'get', '/business/me')).status).toBe(200);
        await Promise.all([block('customer', customer.id), block('business', business.id)]);

        expectBlocked(await as(customer, 'get', '/user-points'), 401); // authenticate, cliente
        expectBlocked(await as(business, 'get', '/transactions'), 401); // authenticate, negocio
        expectBlocked(await as(business, 'get', '/business/me'), 401); // requireBusiness
        expectBlocked(await as(business, 'post', '/user-points/add').send({ userId: customer.id, purchaseAmount: 100 }), 401);
        expect(await balance()).toBe(50);
    });

    it('un token antiguo sin rol también se rechaza', async () => {
        const legacy = (id: string) => ({ auth: `Bearer ${jwt.sign({ sub: id }, JWT_SECRET)}` });
        expect((await as(legacy(customer.id), 'get', '/user-points')).status).toBe(200);
        await Promise.all([block('customer', customer.id), block('business', business.id)]);
        expectBlocked(await as(legacy(customer.id), 'get', '/user-points'), 401);
        expectBlocked(await as(legacy(business.id), 'get', '/user-points'), 401);
    });

    it.each(['customer', 'business'] as const)('renovar la sesión (%s): 403, también con un token recién rotado', async (type) => {
        const who = type === 'customer' ? customer : business;
        const rotated = await refresh(who.refreshToken);
        expect(rotated.status).toBe(200);
        await block(type, who.id);
        expectBlocked(await refresh(rotated.body.refreshToken), 403);
        expectBlocked(await refresh(who.refreshToken), 403);
        expect((await refresh('no-es-un-token')).status).toBe(401);
    });

    it.each(['customer', 'business'] as const)('entrar con Google o correo (%s): 403 y no se crea sesión', async (type) => {
        const who = type === 'customer' ? customer : business;
        const login = () => request(app).post('/auth/login').send({ idToken: who.email });
        expect((await login()).status).toBe(200);
        await block(type, who.id);
        expectBlocked(await login(), 403);
        const model = (type === 'customer' ? UserModel : BusinessModel) as mongoose.Model<any>;
        expect(await model.findById(who.id).lean()).toMatchObject({ refreshTokens: [] });
    });

    it('entrar como cajero: 403 solo con la contraseña correcta', async () => {
        const login = (password: string) => request(app).post('/auth/cashier-login').send({ email: business.email, password });
        await block('business', business.id);
        const wrong = await login('otra');
        expect(wrong.status).toBe(401);
        expect(wrong.body.code).toBeUndefined();
        expectBlocked(await login('sucursal'), 403);
    });

    it('sin SUPPORT_EMAIL usa el correo público, y el texto no contiene "pin"', async () => {
        delete process.env.SUPPORT_EMAIL;
        await block('customer', customer.id);
        const { message } = (await refresh(customer.refreshToken)).body;
        expect(message).toContain('rewardshubplat@gmail.com');
        expect(message.toLowerCase()).not.toContain('pin');
    });
});

describe('bloquear y desbloquear', () => {
    it('guarda motivo, fecha y autor, cierra las sesiones y lo anota', async () => {
        await refresh(customer.refreshToken);
        const res = await block('customer', customer.id, { reason: `  ${REASON} ` });
        expect(res.body).toEqual({ isBlocked: true, billingFailed: false });
        const doc = await UserModel.findById(customer.id).lean();
        expect(doc!.block).toMatchObject({ reason: REASON, by: 'uid-admin', at: expect.any(Date) });
        expect(doc!.refreshTokens).toEqual([]);
        expect(doc!.rotatedRefreshTokens).toEqual([]);
        expect(await PlatformAuditLogModel.findOne().lean()).toMatchObject({
            action: 'account.block', targetType: 'customer', targetId: customer.id, reason: REASON, adminUid: 'uid-admin',
            before: { isBlocked: false }, after: { isBlocked: true },
        });
    });

    it('repetir, o pedirlo dos veces a la vez, no falla ni duplica', async () => {
        const first = await Promise.all([block('customer', customer.id), block('customer', customer.id)]);
        expect(first.map((r) => r.status)).toEqual([200, 200]);
        const { block: saved } = (await UserModel.findById(customer.id).lean())!;
        expect((await block('customer', customer.id, { reason: 'Otro' })).status).toBe(200);
        expect((await UserModel.findById(customer.id).lean())!.block).toEqual(saved);
        expect((await unblock('customer', customer.id)).body).toEqual({ isBlocked: false, billingFailed: false });
        expect((await unblock('customer', customer.id)).status).toBe(200);
        expect(await actions()).toEqual(['account.block', 'account.unblock']);
    });

    it('al desbloquear hay que volver a entrar', async () => {
        await block('customer', customer.id);
        // Una renovación que ya iba en camino cuando se bloqueó
        await authService.rotateRefreshToken(UserModel, customer.id, 'x', customer.refreshToken);
        await unblock('customer', customer.id);
        expect((await UserModel.findById(customer.id).lean())).not.toHaveProperty('block');
        expect((await refresh(customer.refreshToken)).status).toBe(401);
        expect((await request(app).post('/auth/login').send({ idToken: customer.email })).status).toBe(200);
    });

    it('exige motivo, un tipo conocido, una cuenta que exista y ser administrador', async () => {
        for (const reason of [undefined, '', '   ', 'x'.repeat(301), { $ne: '' }]) {
            expect((await block('customer', customer.id, { reason })).status).toBe(400);
        }
        expect((await block('customer', customer.id, { pauseBilling: 'sí' })).status).toBe(400);
        expect((await block('flag' as Kind, customer.id)).status).toBe(404);
        expect((await block('customer', 'no-es-un-id')).status).toBe(404);
        expect((await block('customer', String(new Types.ObjectId()))).status).toBe(404);
        for (const path of [`/accounts/customer/${customer.id}/block`, `/accounts/customer/${customer.id}/unblock`, `/businesses/${business.id}/temporary-pin`]) {
            expect((await request(app).post(`/platform-admin${path}`).send({ reason: REASON })).status).toBe(401);
        }
        expect((await UserModel.findById(customer.id).lean())!.block).toBeUndefined();
        expect(await actions()).toEqual([]);
    });

    it('el motivo solo se ve en el panel', async () => {
        await Promise.all([block('customer', customer.id), block('business', business.id)]);
        const seen = await admin('get', `/customers/${customer.id}`);
        expect(seen.body.customer).toMatchObject({ isBlocked: true, block: { reason: REASON, by: 'uid-admin' } });
        expect((await admin('get', `/businesses/${business.id}`)).body.business.block.reason).toBe(REASON);
        expect((await admin('get', '/businesses')).body.items[0].isBlocked).toBe(true);
        expect((await admin('get', '/customers')).body.items[0].isBlocked).toBe(true);
        for (const doc of [await UserModel.findById(customer.id), await BusinessModel.findById(business.id)]) {
            expect(JSON.stringify(doc)).not.toContain(REASON);
        }
    });
});

describe('negocio bloqueado', () => {
    const publicViews = async () => {
        const paths = ['/business/nearby?latitude=19&longitude=-99', '/business/in-bounds?minLat=18&maxLat=20&minLng=-100&maxLng=-98',
            '/business/all', '/business/all?latitude=19&longitude=-99'];
        const lists = await Promise.all(paths.map((p) => request(app).get(p)));
        const [rewards, plans, detail] = await Promise.all([
            request(app).get(`/rewards/business/${business.id}`), request(app).get(`/memberships/plans/business/${business.id}`),
            request(app).get(`/business/${business.id}`),
        ]);
        return [...lists.map((r) => r.body.count), rewards.body.length, plans.body.length, detail.status];
    };

    it('desaparece del mapa, de las listas, de sus recompensas y de sus planes, y vuelve al desbloquear', async () => {
        await MembershipPlanModel.create({ businessId: business.id, name: 'P', description: 'x', benefit: 'x', durationDays: 30, price: 1 });
        expect(await publicViews()).toEqual([1, 1, 1, 1, 1, 1, 200]);
        await block('business', business.id);
        expect(await publicViews()).toEqual([0, 0, 0, 0, 0, 0, 404]);
        await unblock('business', business.id);
        expect(await publicViews()).toEqual([1, 1, 1, 1, 1, 1, 200]);
    });

    it('un pago en Stripe no lo desbloquea', async () => {
        await subscribe();
        await block('business', business.id);
        const webhook = (type: string, object: object) => request(app).post('/webhooks/stripe').set('stripe-signature', 'x')
            .set('Content-Type', 'application/json').send(JSON.stringify({ type, data: { object } }));
        expect((await webhook('checkout.session.completed', { metadata: { businessId: business.id, planType: 'monthly' }, subscription: 'sub_1' })).status).toBe(200);
        await webhook('customer.subscription.updated', { id: 'sub_1', status: 'active', trial_end: null, items: { data: [{}] } });

        const doc = await BusinessModel.findById(business.id).lean();
        expect(doc!.status).toBe('active'); // el pago sí llegó
        expect(doc!.block!.reason).toBe(REASON);
        expectBlocked(await as(business, 'get', '/business/me'), 401);
        expect((await publicViews()).slice(0, 4)).toEqual([0, 0, 0, 0]);
    });

    it('sus códigos a domicilio se rechazan y siguen valiendo si vuelve', async () => {
        await RedemptionCodeModel.create({ code: 'ABC123', businessId: business.id, amount: 100, expiresAt: new Date(Date.now() + 1e6) });
        const claim = () => as(customer, 'post', '/delivery/claim').send({ code: 'ABC123' });
        await block('business', business.id);
        const rejected = await claim();
        expect(rejected.status).toBe(409);
        expect(rejected.body).toEqual({ code: 'BUSINESS_UNAVAILABLE', message: 'Este negocio no está disponible por el momento' });
        expect(await balance()).toBe(50);
        await unblock('business', business.id);
        expect((await claim()).status).toBe(200);
        expect(await balance()).toBe(60);
    });

    it('sus recompensas no salen en avisos ni en el pase, y el cliente conserva sus puntos', async () => {
        await block('business', business.id);
        expect(await runNotificationBatch()).toEqual({ processed: 1, sent: 0 });
        expect(sendEmail).not.toHaveBeenCalled();
        expect((await getUserPassData(customer.id)).redeemableBusinesses).toEqual([]);
        expect((await as(customer, 'get', '/user-points')).body.businessPoints[0].points).toBe(50);

        await unblock('business', business.id);
        expect((await runNotificationBatch()).sent).toBe(1);
        expect((await getUserPassData(customer.id)).redeemableBusinesses).toHaveLength(1);
    });
});

describe('cliente bloqueado', () => {
    it('en la caja: "Esta cuenta está suspendida" y nada cambia', async () => {
        const plan = await MembershipPlanModel.create({ businessId: business.id, name: 'P', description: 'x', benefit: 'x', durationDays: 30, price: 1 });
        const register = {
            points: () => as(business, 'get', `/user-points/${customer.id}`),
            memberships: () => as(business, 'get', `/memberships/client/${customer.id}`),
            add: () => as(business, 'post', '/user-points/add').send({ userId: customer.id, purchaseAmount: 100 }),
            subtract: () => as(business, 'post', '/user-points/subtract').send({ userId: customer.id, pointsToSubtract: 10, rewardSystemId: points }),
            activate: () => as(business, 'post', '/memberships/activate').send({ userId: customer.id, planId: String(plan._id) }),
        };
        const statuses: number[] = [];
        for (const call of Object.values(register)) statuses.push((await call()).status);
        expect(statuses).toEqual([200, 200, 200, 200, 201]);
        const membership = await ClientMembershipModel.findOne().lean();
        const redeem = () => as(business, 'post', '/memberships/redeem').send({ userId: customer.id, membershipId: String(membership!._id) });

        await block('customer', customer.id);
        for (const call of [...Object.values(register), redeem]) {
            const res = await call();
            expect(res.status).toBe(403);
            expect(res.body).toEqual({ code: 'CUSTOMER_BLOCKED', message: 'Esta cuenta está suspendida' });
        }
        expect(await balance()).toBe(50);
        expect(await TransactionModel.countDocuments()).toBe(2);

        await unblock('customer', customer.id);
        expect((await redeem()).status).toBe(200);
        expect((await register.add()).status).toBe(200);
    });

    it('no puede reclamar códigos', async () => {
        await RedemptionCodeModel.create({ code: 'ABC123', businessId: business.id, amount: 100, expiresAt: new Date(Date.now() + 1e6) });
        await block('customer', customer.id);
        expectBlocked(await as(customer, 'post', '/delivery/claim').send({ code: 'ABC123' }), 401);
        expect((await RedemptionCodeModel.findOne().lean())!.isRedeemed).toBe(false);
    });

    it('no recibe notificaciones, correos ni recordatorios', async () => {
        await FeatureFlagModel.create({ key: 'daily_engagement_push', enabled: true, description: 'x', apps: ['server'] });
        await UserModel.create({ username: 'Beto', email: 'beto@test.com', passHash: 'x', fcmToken: 'push-beto' });
        await block('customer', customer.id);
        expect((await runNotificationBatch()).sent).toBe(0);
        expect(mockPush).not.toHaveBeenCalled();
        await runEngagementBatch();
        expect(mockMulticast.mock.calls[0][0].tokens).toEqual(['push-beto']);

        const remind = (userEmail: string) => as(business, 'post', '/business/send-reminder').send({ userEmail, rewardTitle: 'Café' });
        expect((await remind('ANA@test.com')).status).toBe(403);
        expect(sendRewardReminderEmail).not.toHaveBeenCalled();
        expect((await remind('beto@test.com')).status).toBe(200);
    });
});

describe('cobros', () => {
    const PAUSE = ['sub_1', { pause_collection: { behavior: 'void' } }, expect.anything()];
    const RESUME = ['sub_1', { pause_collection: '' }, expect.anything()];

    it('pausa al bloquear y reanuda al desbloquear', async () => {
        await subscribe();
        expect((await block('business', business.id, { pauseBilling: true })).body).toEqual({ isBlocked: true, billingFailed: false });
        expect(mockUpdate.mock.calls).toEqual([PAUSE]);
        expect((await admin('get', `/businesses/${business.id}`)).body.business.subscription).toMatchObject({ canPauseBilling: true, billingPause: 'paused' });
        await block('business', business.id, { pauseBilling: true });
        expect(mockUpdate).toHaveBeenCalledTimes(1);

        expect((await unblock('business', business.id)).body.billingFailed).toBe(false);
        expect(mockUpdate.mock.calls[1]).toEqual(RESUME);
        expect(await billingPause()).toBeUndefined();
        expect(await actions()).toEqual(['account.block', 'billing.pause', 'account.unblock', 'billing.resume']);
    });

    it('sin elegirlo, o sin nada que cobrar, no llama a Stripe', async () => {
        await subscribe();
        await block('business', business.id);
        await unblock('business', business.id);
        for (const extra of [{ membershipStatus: 'canceled', stripeStatus: 'canceled' }, { membershipStatus: 'lifetime' }]) {
            await SubscriptionModel.deleteMany({});
            await subscribe(extra);
            expect((await block('business', business.id, { pauseBilling: true })).body.billingFailed).toBe(false);
            await unblock('business', business.id);
        }
        await SubscriptionModel.deleteMany({});
        expect((await block('business', business.id, { pauseBilling: true })).body.billingFailed).toBe(false);
        expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('si Stripe falla el bloqueo queda, avisa y se puede reintentar', async () => {
        await subscribe();
        mockUpdate.mockRejectedValueOnce(new Error('timeout'));
        const failed = await block('business', business.id, { pauseBilling: true });
        expect(failed.status).toBe(200);
        expect(failed.body).toEqual({ isBlocked: true, billingFailed: true });
        expectBlocked(await as(business, 'get', '/business/me'), 401);
        expect(await billingPause()).toBe('pause_pending');

        expect((await block('business', business.id, { pauseBilling: true })).body.billingFailed).toBe(false);
        expect(await billingPause()).toBe('paused');
        expect(await actions()).toEqual(['account.block', 'billing.pause']);
    });

    it('si no se supo si Stripe pausó, al desbloquear se quita igual; y reanudar también se reintenta', async () => {
        await subscribe();
        mockUpdate.mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'));
        await block('business', business.id, { pauseBilling: true });
        expect((await unblock('business', business.id)).body).toEqual({ isBlocked: false, billingFailed: true });
        expect((await as(business, 'get', '/business/me')).status).toBe(200);
        expect(await billingPause()).toBe('resume_pending');
        expect(JSON.stringify((await as(business, 'get', '/subscription/me')).body)).not.toContain('resume_pending');

        expect((await unblock('business', business.id)).body.billingFailed).toBe(false);
        expect(mockUpdate.mock.calls[2]).toEqual(RESUME);
        expect(await billingPause()).toBeUndefined();
    });

    it('una suscripción cancelada durante el bloqueo no estorba al desbloquear', async () => {
        await subscribe();
        await block('business', business.id, { pauseBilling: true });
        await SubscriptionModel.updateOne({}, { membershipStatus: 'canceled', stripeStatus: 'canceled' });
        expect((await unblock('business', business.id)).body.billingFailed).toBe(false);
        expect(mockUpdate).toHaveBeenCalledTimes(1);
        expect(await billingPause()).toBeUndefined();
    });

    it('la pausa es de una suscripción: repetir su aviso no la borra, contratar otra sí', async () => {
        const { activateSubscription } = await import('../src/services/subscription.service');
        await subscribe({ billingPause: 'paused' });
        await activateSubscription(business.id, 'monthly', 'sub_1');
        expect(await billingPause()).toBe('paused');
        await activateSubscription(business.id, 'monthly', 'sub_2');
        expect(await billingPause()).toBeUndefined();
    });

    it('un negocio con los cobros en pausa no suma al ingreso mensual', async () => {
        const sub = (customerId: string, extra = {}) => ({
            customer: customerId, currency: 'mxn', discounts: [], ...extra,
            items: { data: [{ quantity: 1, price: { unit_amount: 49900, recurring: { interval: 'month', interval_count: 1 } } }] },
        });
        mockList.mockResolvedValue([sub('cus_1', { pause_collection: { behavior: 'void' } }), sub('cus_2')]);
        expect(await getMonthlyIncome(new Set(['cus_1', 'cus_2']))).toEqual({ amounts: [{ currency: 'MXN', amount: 499 }], free: 0 });
    });

    it('muestra las facturas abiertas, y lo dice si Stripe falla', async () => {
        const path = `/businesses/${business.id}/open-invoices`;
        expect((await admin('get', path)).body).toEqual({ invoices: [] });
        await subscribe();
        mockInvoices.mockResolvedValueOnce({
            data: [{ id: 'in_1', number: 'A-1', amount_remaining: 49900, currency: 'mxn', created: 1_770_000_000, next_payment_attempt: 1_770_100_000, extra: 'x' }],
        });
        expect((await admin('get', path)).body.invoices).toEqual([{
            id: 'in_1', number: 'A-1', amount: 499, currency: 'MXN', createdAt: '2026-02-02T02:40:00.000Z',
            nextAttemptAt: '2026-02-03T06:26:40.000Z', url: expect.stringMatching(/^https:\/\/dashboard\.stripe\.com\/.*invoices\/in_1$/),
        }]);
        expect(mockInvoices).toHaveBeenCalledWith(expect.objectContaining({ customer: 'cus_1', status: 'open' }), expect.anything());
        mockInvoices.mockRejectedValueOnce(new Error('x'));
        expect((await admin('get', path)).status).toBe(502);
    });
});

describe('PIN temporal', () => {
    const send = (id = business.id) => admin('post', `/businesses/${id}/temporary-pin`);

    it('lo manda por correo y lo anota, sin mostrarlo', async () => {
        const res = await send();
        expect(res.body).toEqual({ email: business.email });
        const pin = jest.mocked(sendAdminPinEmail).mock.calls[0][2];
        const doc = await BusinessModel.findById(business.id).lean();
        expect(await bcrypt.compare(pin, doc!.adminPinHash!)).toBe(true);
        expect(doc!.isAdminPinTemporary).toBe(true);
        const log = await PlatformAuditLogModel.findOne().lean();
        expect(log).toMatchObject({ action: 'business.temporaryPin', targetId: business.id });
        expect(JSON.stringify(log)).not.toContain(pin);
    });

    it('si el correo falla, el PIN anterior sigue y no se anota', async () => {
        await BusinessModel.updateOne({ _id: business.id }, { adminPinHash: 'anterior' });
        jest.mocked(sendAdminPinEmail).mockRejectedValueOnce(new Error('smtp'));
        expect((await send()).status).toBe(502);
        expect((await BusinessModel.findById(business.id).lean())!.adminPinHash).toBe('anterior');
        expect(await actions()).toEqual([]);
    });

    it('no aplica a un negocio bloqueado ni a uno que no existe', async () => {
        expect((await send(String(new Types.ObjectId()))).status).toBe(404);
        await block('business', business.id);
        expect((await send()).status).toBe(409);
        expect(sendAdminPinEmail).not.toHaveBeenCalled();
    });
});
