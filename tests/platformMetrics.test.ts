/**
 * Métricas, clientes, negocios y registro del panel de la plataforma.
 *
 * El reloj está fijo en las 20:00 del 9 de marzo en la Ciudad de México, que en
 * UTC ya es el día 10: cualquier corte de día hecho en UTC rompe estas pruebas.
 */
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import app from '../src/app';
import { calendarPeriods, mexicoDay, startOfMexicoDay } from '../src/helpers/mexicoTime';
import { searchRegex } from '../src/helpers/searchText';
import { subscriptionState } from '../src/helpers/subscriptionState';
import { createTtlCache } from '../src/helpers/ttlCache';
import { BusinessModel } from '../src/models/business.model';
import { PlatformAuditLogModel } from '../src/models/platformAuditLog.model';
import { SubscriptionModel } from '../src/models/subscription.model';
import { SystemModel } from '../src/models/system.model';
import { TransactionModel } from '../src/models/transaction.model';
import { UserModel } from '../src/models/user.model';
import { UserPointsModel } from '../src/models/userPoints.model';
import { resetMetricsCache } from '../src/services/platformMetrics.service';
import { monthlyCents, resetIncomeCache } from '../src/services/stripeIncome.service';
import { backfillStripeStatus, checkTarget } from '../scripts/backfill-stripe-status';

const mockGetUsers = jest.fn();
const mockList = jest.fn();
const mockRetrieve = jest.fn();
jest.mock('firebase-admin', () => ({
    __esModule: true,
    default: {
        initializeApp: jest.fn(),
        credential: { cert: jest.fn() },
        auth: () => ({
            verifyIdToken: async () => ({
                uid: 'uid-admin', email_verified: true, auth_time: Date.now() / 1000 - 60, firebase: { sign_in_provider: 'google.com' },
            }),
            getUsers: (ids: unknown) => mockGetUsers(ids),
        }),
    },
}));
jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
    subscriptions: {
        list: (...args: unknown[]) => ({ autoPagingToArray: () => mockList(...args) }),
        retrieve: (id: string) => mockRetrieve(id),
    },
    webhooks: { constructEvent: (body: Buffer) => JSON.parse(body.toString()) },
})));
jest.mock('../src/services/email.service');

const NOW = new Date('2026-03-10T02:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const SECRETS = ['HASH-SECRETO', 'SESION-SECRETA', 'TOKEN-CORREO', 'TOKEN-CLAVE', 'TOKEN-PUSH', 'PIN-SECRETO', 'SUCURSAL-SECRETA'];
const MODELS = [
    BusinessModel, PlatformAuditLogModel, SubscriptionModel, SystemModel, TransactionModel, UserModel, UserPointsModel,
] as unknown as mongoose.Model<any>[];

let mongod: MongoMemoryReplSet;

const get = (path: string) => request(app).get(`/platform-admin${path}`).set('Authorization', 'Bearer t');
const secrets = {
    passHash: SECRETS[0], refreshTokens: [SECRETS[1]], rotatedRefreshTokens: [{ token: SECRETS[1], replacedBy: SECRETS[1], rotatedAt: NOW }],
    verificationToken: SECRETS[2], resetPasswordToken: SECRETS[3],
};
let serial = 0;
const customer = async (name: string, extra = {}) => (await UserModel.create({
    username: name, email: `c${++serial}@test.com`, isVerified: true, fcmToken: SECRETS[4], createdAt: daysAgo(200), ...secrets, ...extra,
}))._id as Types.ObjectId;

/** Negocio con sucursal, sistema y suscripción, salvo que se indique lo contrario. */
const business = async (name: string, options: { sub?: object | null; branch?: boolean; system?: boolean; data?: object } = {}) => {
    const { sub = null, branch = true, system = true, data = {} } = options;
    const doc = await BusinessModel.create({
        username: name, email: `n${++serial}@test.com`, isVerified: true, createdAt: daysAgo(200),
        adminPinHash: SECRETS[5], branchPassHash: SECRETS[6],
        locations: branch ? [{ name: 'Centro', address: 'Calle 1', latitude: 19, longitude: -99, isMain: true }] : [],
        ...secrets, ...data,
    });
    if (system) {
        await SystemModel.create({ businessId: doc._id, type: 'points', name: 'Puntos', pointsConversion: { amount: 10, currency: 'MXN', points: 1 } });
    }
    if (sub) {
        await SubscriptionModel.create({ businessId: doc._id, stripeCustomerId: `cus_${name}`, planType: 'monthly', membershipStatus: 'active', ...sub });
    }
    return doc._id as Types.ObjectId;
};
const PAYING = { stripeStatus: 'active', stripeSubscriptionId: 'sub_paga' };
const transaction = (businessId: Types.ObjectId, userId: Types.ObjectId, createdAt: Date | string, extra = {}) =>
    TransactionModel.create({ businessId, userId, businessName: 'Negocio', type: 'add', items: [], createdAt, ...extra });
const stripeSub = (customerId: string, extra: object = {}) => ({
    customer: customerId, currency: 'mxn', discounts: [],
    items: { data: [{ quantity: 1, price: { unit_amount: 49900, recurring: { interval: 'month', interval_count: 1 } } }] },
    ...extra,
});

beforeAll(async () => {
    mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongod.getUri(), { dbName: 'platform-metrics-test' });
    // El modelo de suscripciones declara dos veces el mismo índice, y crear el segundo falla
    await Promise.all(MODELS.map((m) => m.init().catch(() => undefined)));
}, 120_000);

afterAll(async () => {
    jest.useRealTimers();
    await mongoose.disconnect();
    await mongod.stop();
});

beforeEach(async () => {
    process.env.PLATFORM_ADMIN_UIDS = 'uid-admin';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec';
    // Solo se congela la fecha: MongoDB necesita sus temporizadores
    jest.useFakeTimers({
        now: NOW,
        doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance', 'hrtime', 'queueMicrotask'],
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    mockGetUsers.mockReset().mockResolvedValue({ users: [], notFound: [] });
    mockList.mockReset().mockResolvedValue([]);
    mockRetrieve.mockReset();
    await Promise.all(MODELS.map((m) => m.deleteMany({})));
    resetMetricsCache();
    resetIncomeCache();
});

afterEach(() => jest.restoreAllMocks());

describe('helpers', () => {
    it('el día empieza a medianoche de la Ciudad de México, con y sin horario de verano', () => {
        expect(mexicoDay(new Date('2026-03-09T05:59:59Z'))).toBe('2026-03-08');
        expect(mexicoDay(new Date('2026-03-09T06:00:00Z'))).toBe('2026-03-09');
        expect(startOfMexicoDay('2026-03-09').toISOString()).toBe('2026-03-09T06:00:00.000Z');
        expect(startOfMexicoDay('2021-07-01').toISOString()).toBe('2021-07-01T05:00:00.000Z');
    });

    it('el periodo anterior dura lo mismo que el actual, con hoy a medias', () => {
        const { firstDay, current, previous } = calendarPeriods(7, NOW);
        expect(firstDay).toBe('2026-03-03');
        expect(current.$gte.toISOString()).toBe('2026-03-03T06:00:00.000Z');
        expect(previous.$gte.toISOString()).toBe('2026-02-24T06:00:00.000Z');
        expect(previous.$lte.getTime() - previous.$gte.getTime()).toBe(current.$lte.getTime() - current.$gte.getTime());
    });

    it('la búsqueda ignora acentos y toma los símbolos literalmente', () => {
        expect(searchRegex('jose').test('José')).toBe(true);
        expect(searchRegex('JOSÉ').test('jose')).toBe(true);
        expect(searchRegex('.*').test('cualquiera')).toBe(false);
        expect(searchRegex('a.b').test('axb')).toBe(false);
        expect(() => searchRegex('(((')).not.toThrow();
    });

    it.each([
        [{ membershipStatus: 'active', stripeStatus: 'trialing' }, 'trial'],
        [{ membershipStatus: 'active', stripeStatus: 'active' }, 'paying'],
        [{ membershipStatus: 'active' }, 'unknown'],
        [{ membershipStatus: 'none', stripeStatus: 'unpaid' }, 'past_due'],
        [{ membershipStatus: 'past_due' }, 'past_due'],
        [{ membershipStatus: 'lifetime', stripeStatus: 'canceled' }, 'lifetime'],
        [{ membershipStatus: 'canceled', stripeStatus: 'canceled' }, 'canceled'],
        [{ membershipStatus: 'none' }, 'none'],
        [null, 'none'],
    ])('estado de la suscripción %j: %s', (sub, state) => {
        expect(subscriptionState(sub as any)).toBe(state);
    });

    it('la caché comparte la carga en curso, vence y no guarda errores', async () => {
        const cache = createTtlCache<number>(1000);
        const load = jest.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(1);
        await expect(cache.get('a', load)).rejects.toThrow('x');
        expect(await Promise.all([cache.get('a', load), cache.get('a', load)])).toEqual([1, 1]);
        expect(load).toHaveBeenCalledTimes(2);
        jest.setSystemTime(NOW.getTime() + 1001);
        await cache.get('a', load);
        expect(load).toHaveBeenCalledTimes(3);
    });
});

describe('acceso', () => {
    it.each([
        ['get', '/summary'], ['get', '/timeseries'], ['get', '/attention'], ['get', '/businesses'], ['get', `/businesses/${'a'.repeat(24)}`],
        ['get', '/customers'], ['get', `/customers/${'a'.repeat(24)}`], ['get', '/audit'], ['patch', `/accounts/customer/${'a'.repeat(24)}/internal`],
    ] as const)('%s %s exige la sesión del administrador', async (method, path) => {
        expect((await request(app)[method](`/platform-admin${path}`)).status).toBe(401);
        process.env.PLATFORM_ADMIN_UIDS = 'otro';
        expect((await request(app)[method](`/platform-admin${path}`).set('Authorization', 'Bearer t')).status).toBe(403);
    });
});

describe('resumen', () => {
    it('cuenta cada cosa según su definición y deja fuera las cuentas internas', async () => {
        const [ana, beto, tester] = await Promise.all([customer('Ana'), customer('Beto'), customer('Tester', { isInternal: true })]);
        const paying = await business('paga', { sub: PAYING });
        const trial = await business('prueba', { sub: { stripeStatus: 'trialing', trialEnd: daysAgo(-20) }, data: { createdAt: daysAgo(5) } });
        const lifetime = await business('vida', { sub: { planType: 'lifetime_access', membershipStatus: 'lifetime' }, data: { createdAt: daysAgo(40) } });
        const internal = await business('interno', { sub: PAYING, data: { isInternal: true, createdAt: daysAgo(1) } });

        await transaction(paying, ana, daysAgo(6.9), { purchaseAmount: 100 });
        await transaction(paying, ana, daysAgo(2), { type: 'subtract' });
        await transaction(paying, tester, daysAgo(1));      // cliente interno
        await transaction(internal, ana, daysAgo(1));       // negocio interno
        await transaction(trial, beto, daysAgo(7.1));       // fuera de los 7 días
        await transaction(lifetime, beto, daysAgo(45));     // periodo anterior

        const { status, body } = await get('/summary');
        expect(status).toBe(200);
        expect(body).toMatchObject({
            activeBusinesses: { value: 1, previous: 1 },
            activeCustomers: { value: 2, previous: 1 },
            transactions: { given: { value: 2, previous: 1 }, redeemed: { value: 1, previous: 0 } },
            newBusinesses: { value: 1, previous: 1 },
            subscriptions: { paying: 1, trial: 1, lifetime: 1, past_due: 0, unknown: 0 },
        });
        expect(body.funnel).toEqual([
            { step: 'registered', count: 3 }, { step: 'branch', count: 3 }, { step: 'system', count: 3 },
            { step: 'first_transaction', count: 3 }, { step: 'ten_customers', count: 0 }, { step: 'paying', count: 1 },
        ]);
        expect(body.ageMs).toBe(0);

        const all = (await get('/summary?includeInternal=true')).body;
        expect(all.activeBusinesses.value).toBe(2);
        expect(all.subscriptions.paying).toBe(2);
        expect(all.transactions.given.value).toBe(4);
    });

    it('un negocio real no queda activo por las pruebas de un cliente interno', async () => {
        const id = await business('real', { sub: PAYING });
        await transaction(id, await customer('Tester', { isInternal: true }), daysAgo(1));
        expect((await get('/summary')).body.activeBusinesses.value).toBe(0);
        expect((await get('/businesses')).body.items[0]).toMatchObject({ lastTransactionAt: null, customers: 0 });
    });

    it('el embudo pide 10 clientes distintos, no 10 transacciones', async () => {
        const [nine, ten] = [await business('nueve'), await business('diez')];
        const people = await Promise.all(Array.from({ length: 10 }, (_, i) => customer(`p${i}`)));
        await Promise.all(people.map((p) => transaction(ten, p, daysAgo(3))));
        await Promise.all([...people.slice(0, 9), people[0]].map((p) => transaction(nine, p, daysAgo(3))));
        const { funnel } = (await get('/summary')).body;
        expect(funnel.find((f: any) => f.step === 'ten_customers').count).toBe(1);
    });

    it('se guarda 30 segundos', async () => {
        expect((await get('/summary')).body.funnel[0].count).toBe(0);
        await business('nuevo');
        jest.setSystemTime(NOW.getTime() + 12_000);
        expect((await get('/summary')).body).toMatchObject({ ageMs: 12_000, funnel: expect.arrayContaining([{ step: 'registered', count: 0 }]) });
        jest.setSystemTime(NOW.getTime() + 30_001);
        expect((await get('/summary')).body.funnel[0].count).toBe(1);
    });
});

describe('ingreso mensual', () => {
    const coupon = (data: object, end: number | null = null) => ({ end, source: { coupon: { duration: 'forever', ...data } } });
    const yearly = { items: { data: [{ quantity: 1, price: { unit_amount: 480000, recurring: { interval: 'year', interval_count: 1 } } }] } };

    it.each([
        ['mensual', {}, 49900],
        ['anual: un doceavo', yearly, 40000],
        ['25 % de descuento', { discounts: [coupon({ percent_off: 25 })] }, 37425],
        ['descuento fijo en un plan anual', { ...yearly, discounts: [coupon({ amount_off: 120000 })] }, 30000],
        ['cupón ya vencido', { discounts: [coupon({ percent_off: 50 }, NOW.getTime() / 1000 - 1)] }, 49900],
        ['cupón de una sola vez', { discounts: [coupon({ percent_off: 100, duration: 'once' })] }, 49900],
        ['descuento mayor al precio', { discounts: [coupon({ amount_off: 99999 })] }, 0],
    ])('%s', (_name, extra, cents) => {
        expect(monthlyCents(stripeSub('cus', extra) as any, NOW.getTime())).toBeCloseTo(cents, 5);
    });

    it('solo suma suscripciones activas de negocios que cuentan', async () => {
        await business('a', { sub: PAYING });
        await business('gratis', { sub: { ...PAYING, stripeSubscriptionId: 'sub_2' } });
        await business('interno', { sub: { ...PAYING, stripeSubscriptionId: 'sub_3' }, data: { isInternal: true } });
        mockList.mockResolvedValue([
            stripeSub('cus_a'), stripeSub('cus_interno'), stripeSub('cus_de_otro_proyecto'),
            stripeSub('cus_gratis', { discounts: [coupon({ percent_off: 100 })] }),
        ]);
        expect((await get('/summary')).body.income).toEqual({ amounts: [{ currency: 'MXN', amount: 499 }], free: 1 });
        expect(mockList.mock.calls[0][0].status).toBe('active'); // sin pruebas
    });

    it('si Stripe no responde, el resto del resumen sigue saliendo', async () => {
        mockList.mockRejectedValue(new Error('caído'));
        const { status, body } = await get('/summary');
        expect(status).toBe(200);
        expect(body.income).toBeNull();
    });
});

describe('serie por día', () => {
    it('separa los días a medianoche de la Ciudad de México y rellena los vacíos', async () => {
        const [id, ana] = [await business('a'), await customer('Ana')];
        await transaction(id, ana, '2026-03-09T05:59:00Z', { purchaseAmount: 10.1 }); // 23:59 del día 8
        await transaction(id, ana, '2026-03-09T06:01:00Z', { purchaseAmount: 0.1 });  // 00:01 del día 9
        await transaction(id, ana, '2026-03-10T01:00:00Z', { purchaseAmount: 0.2 });  // 19:00 del día 9
        await transaction(id, ana, '2026-03-10T01:30:00Z', { type: 'subtract' });
        await transaction(id, ana, '2026-03-03T05:59:00Z');                           // antes del periodo

        const { days } = (await get('/timeseries?days=7')).body;
        expect(days.map((d: any) => d.date)).toEqual([
            '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09',
        ]);
        expect(days[0]).toMatchObject({ given: 0, redeemed: 0, sales: 0 });
        expect(days[5]).toMatchObject({ given: 1, redeemed: 0, sales: 10.1 });
        expect(days[6]).toMatchObject({ given: 2, redeemed: 1, sales: 0.3, activeBusinesses: 1, activeCustomers: 1 });
    });

    it('cuenta altas por día y excluye las internas', async () => {
        const night = new Date('2026-03-09T04:00:00Z'); // 22:00 del día 8
        await business('nuevo', { data: { createdAt: night } });
        await customer('Ana', { createdAt: night });
        await customer('Tester', { createdAt: night, isInternal: true });
        const day = (body: any) => body.days.find((d: any) => d.date === '2026-03-08');
        expect(day((await get('/timeseries?days=7')).body)).toMatchObject({ newBusinesses: 1, newCustomers: 1 });
        expect(day((await get('/timeseries?days=7&includeInternal=true')).body)).toMatchObject({ newCustomers: 2 });
    });

    it('solo acepta 7, 30 o 90 días', async () => {
        expect((await get('/timeseries?days=90')).body.days).toHaveLength(90);
        expect((await get('/timeseries?days=5000')).status).toBe(400);
    });
});

describe('negocios que necesitan atención', () => {
    it('lista cada motivo una vez por negocio y pone lo urgente primero', async () => {
        const ana = await customer('Ana');
        await business('sin-sistema', { system: false, data: { createdAt: daysAgo(1) } });
        await business('prueba-nueva', { sub: { stripeStatus: 'trialing', trialEnd: daysAgo(-25) }, data: { createdAt: daysAgo(5) } });
        await business('prueba-por-vencer', { sub: { stripeStatus: 'trialing', trialEnd: daysAgo(-6.9) }, data: { createdAt: daysAgo(23) } });
        await business('no-pago', { sub: { membershipStatus: 'past_due', stripeStatus: 'past_due' } });
        const idle = await business('dormido', { sub: PAYING });
        await transaction(idle, ana, daysAgo(14.1));
        const busy = await business('al-corriente', { sub: PAYING });
        await transaction(busy, ana, daysAgo(13.9));
        await business('de-por-vida', { sub: { membershipStatus: 'lifetime' } });
        await business('cancelado', { sub: { membershipStatus: 'canceled' }, system: false });
        await business('interno', { system: false, data: { isInternal: true } });

        const { items, total } = (await get('/attention')).body;
        expect(total).toBe(4);
        expect(items.map((i: any) => [i.name, i.reasons.map((r: any) => r.type)])).toEqual([
            ['no-pago', ['payment_failed']],
            ['prueba-por-vencer', ['trial_ending', 'idle']],
            ['dormido', ['idle']],
            ['sin-sistema', ['setup']],
        ]);
        expect(items[3].reasons[0].missing).toEqual(['system']);
    });
});

describe('listas', () => {
    it('busca negocios por nombre o correo y filtra por suscripción y actividad', async () => {
        const ana = await customer('Ana');
        const cafe = await business('Café José', { sub: PAYING, data: { email: 'hola@cafe.mx' } });
        const old = await business('Taquería', { sub: { stripeStatus: 'trialing' } });
        await business('Vacío');
        await transaction(cafe, ana, daysAgo(1));
        await transaction(old, ana, daysAgo(30));
        const names = async (query: string) => (await get(`/businesses?${query}`)).body.items.map((b: any) => b.name).sort();
        expect(await names('q=cafe%20jose')).toEqual(['Café José']);
        expect(await names('q=HOLA@CAFE')).toEqual(['Café José']);
        expect(await names('q=.*')).toEqual([]);
        expect(await names('subscription=trial')).toEqual(['Taquería']);
        expect(await names('activity=active')).toEqual(['Café José']);
        expect(await names('activity=inactive')).toEqual(['Taquería']);
        expect(await names('activity=never')).toEqual(['Vacío']);
        expect((await get('/businesses?subscription=x')).status).toBe(400);
        expect((await get('/businesses?activity=x')).status).toBe(400);
    });

    it('devuelve 50 por página, sin repetir ni saltarse a nadie', async () => {
        await UserModel.insertMany(Array.from({ length: 51 }, (_, i) => ({ username: `u${i}`, email: `u${i}@x.com`, passHash: 'x', createdAt: NOW })));
        const [one, two] = [(await get('/customers')).body, (await get('/customers?page=2')).body];
        expect([one.items.length, two.items.length, one.total, one.pageSize]).toEqual([50, 1, 51, 50]);
        expect(new Set([...one.items, ...two.items].map((u: any) => u.id)).size).toBe(51);
        expect((await get('/customers?page=-1')).body.page).toBe(1);
    });

    it('un objeto en la búsqueda no llega a la consulta', async () => {
        await customer('Ana');
        const res = await get('/customers?q[$ne]=x');
        expect([res.status, res.body.total]).toEqual([200, 1]);
    });

    it('el correo buscado no aparece en el log de solicitudes', async () => {
        const written: string[] = [];
        jest.spyOn(process.stdout, 'write').mockImplementation((chunk: any) => { written.push(String(chunk)); return true; });
        await get('/customers?q=ana@privado.com&page=1');
        await new Promise((resolve) => setImmediate(resolve));
        jest.mocked(process.stdout.write).mockRestore();
        const log = written.join('');
        expect(log).toContain('/platform-admin/customers');
        expect(log).not.toContain('privado');
    });
});

describe('correo verificado', () => {
    it('lo decide Firebase, no isVerified', async () => {
        await customer('Sí', { email: 'si@x.com', googleUid: 'uid-si' });
        await customer('No', { email: 'no@x.com' });
        await customer('Falta', { email: 'falta@x.com' });
        await customer('Otro', { email: 'otro@x.com', googleUid: 'uid-otro' });
        await customer('Mal', { email: 'sin arroba' });
        mockGetUsers.mockResolvedValue({ users: [
            { uid: 'uid-si', email: 'Si@x.com', emailVerified: true },
            { uid: 'z', email: 'no@x.com', emailVerified: false },
            { uid: 'uid-otro', email: 'cambiado@x.com', emailVerified: true }, // en Firebase tiene otro correo
        ] });
        const { items } = (await get('/customers')).body;
        expect(Object.fromEntries(items.map((i: any) => [i.name, i.emailVerification]))).toEqual({
            'Sí': 'verified', No: 'unverified', Falta: 'unknown', Otro: 'unknown', Mal: 'unknown',
        });
        expect(mockGetUsers.mock.calls[0][0]).not.toContainEqual({ email: 'sin arroba' });
    });

    it('si Firebase falla, la lista sale con "unknown"', async () => {
        await customer('Ana');
        mockGetUsers.mockRejectedValue(new Error('caído'));
        const res = await get('/customers');
        expect([res.status, res.body.items[0].emailVerification]).toEqual([200, 'unknown']);
    });
});

describe('detalle', () => {
    it('negocio: cuenta, sucursales, suscripción, sistemas y actividad', async () => {
        const id = await business('cafe', { sub: { stripeStatus: 'trialing', trialEnd: daysAgo(-3) } });
        const [ana, tester] = [await customer('Ana'), await customer('Tester', { isInternal: true })];
        await transaction(id, ana, daysAgo(1), { purchaseAmount: 150 });
        await transaction(id, ana, daysAgo(60), { purchaseAmount: 50 });
        await transaction(id, ana, daysAgo(1), { type: 'subtract' });
        await transaction(id, tester, daysAgo(0), { purchaseAmount: 9999 });

        const { business: b } = (await get(`/businesses/${id}`)).body;
        expect(b).toMatchObject({
            name: 'cafe', isActive: true, isInternal: false, customers: 1,
            totals: { given: 2, redeemed: 1, sales: 200 },
            branches: [{ name: 'Centro', address: 'Calle 1', isMain: true }],
            systems: [{ name: 'Puntos', type: 'points', isActive: true }],
            subscription: { state: 'trial', planType: 'monthly', stripeUrl: expect.stringMatching(/^https:\/\/dashboard\.stripe\.com\/.*customers\/cus_cafe$/) },
        });
        expect(b.days).toHaveLength(30);
        expect(b.days[28]).toMatchObject({ date: '2026-03-08', given: 1, redeemed: 1, sales: 150 });
    });

    it('cliente: negocios, transacciones y push, y la consulta queda en el registro', async () => {
        const id = await customer('Ana');
        const cafe = await business('cafe');
        await UserPointsModel.create({ userId: id, businessPoints: [{ businessId: cafe, points: 12, stamps: 3, lastVisit: daysAgo(1) }] });
        await transaction(cafe, id, daysAgo(1), { totalPointsChange: 12, purchaseAmount: 120 });
        await transaction(cafe, id, daysAgo(0.5), { type: 'subtract', totalPointsChange: -5 });

        const { customer: c } = (await get(`/customers/${id}`)).body;
        expect(c).toMatchObject({ name: 'Ana', pushRegistered: true, businesses: [{ name: 'cafe', points: 12, stamps: 3 }] });
        expect(c.transactions.map((t: any) => [t.type, t.points])).toEqual([['redeemed', -5], ['given', 12]]);

        const logs = await PlatformAuditLogModel.find().lean();
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({ action: 'customer.view', targetType: 'customer', targetId: String(id), adminUid: 'uid-admin' });
        expect(JSON.stringify(logs)).not.toContain('@test.com');
    });

    it('si no se puede registrar la consulta, no se muestran los datos', async () => {
        const id = await customer('Ana');
        jest.spyOn(PlatformAuditLogModel, 'create').mockRejectedValue(new Error('sin espacio') as never);
        const res = await get(`/customers/${id}`);
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('Ana');
    });

    it.each(['/customers/abc', `/customers/${'a'.repeat(24)}`, '/businesses/abc', `/businesses/${'a'.repeat(24)}`])('%s: 404, sin registro', async (path) => {
        expect((await get(path)).status).toBe(404);
        expect(await PlatformAuditLogModel.countDocuments()).toBe(0);
    });
});

describe('cuentas internas', () => {
    const mark = (type: string, id: unknown, body: object) =>
        request(app).patch(`/platform-admin/accounts/${type}/${id}/internal`).set('Authorization', 'Bearer t').send(body);

    it('marcar un negocio lo saca de las métricas al instante y queda registrado', async () => {
        const id = await business('pruebas', { sub: PAYING });
        expect((await get('/summary')).body.subscriptions.paying).toBe(1);
        const res = await mark('business', id, { isInternal: true, reason: 'Es mía' });
        expect([res.status, res.body]).toEqual([200, { isInternal: true }]);
        expect((await get('/summary')).body.subscriptions.paying).toBe(0);

        await mark('business', id, { isInternal: true }); // sin cambio, sin registro nuevo
        const { items } = (await get('/audit')).body;
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
            action: 'account.internal', targetName: 'pruebas', reason: 'Es mía',
            changes: [{ field: 'isInternal', before: false, after: true }],
        });
    });

    it('si falla el registro, la marca no se guarda', async () => {
        const id = await customer('Ana');
        jest.spyOn(PlatformAuditLogModel, 'create').mockRejectedValue(new Error('sin espacio') as never);
        expect((await mark('customer', id, { isInternal: true })).status).toBe(500);
        expect((await UserModel.findById(id).lean())?.isInternal).toBeUndefined();
    });

    it('rechaza tipos, ids y valores que no son válidos', async () => {
        const id = await customer('Ana');
        expect((await mark('admin', id, { isInternal: true })).status).toBe(404);
        expect((await mark('business', id, { isInternal: true })).status).toBe(404);
        expect((await mark('customer', 'abc', { isInternal: true })).status).toBe(404);
        expect((await mark('customer', id, { isInternal: 'true' })).status).toBe(400);
        expect((await mark('customer', id, { isInternal: true, reason: { a: 1 } })).status).toBe(400);
    });
});

it('ninguna respuesta incluye hashes, sesiones ni tokens', async () => {
    const [user, id] = [await customer('Ana'), await business('cafe', { sub: PAYING, system: false })];
    await transaction(id, user, daysAgo(1));
    const paths = ['/summary', '/timeseries', '/attention', '/businesses', `/businesses/${id}`, '/customers', `/customers/${user}`, '/audit'];
    for (const path of paths) {
        const res = await get(path);
        expect(res.status).toBe(200);
        SECRETS.forEach((secret) => expect(res.text).not.toContain(secret));
        expect(res.text).not.toMatch(/passHash|googleUid|fcmToken|refreshToken|"stripeCustomerId"/);
    }
});

describe('datos de Stripe', () => {
    const webhook = (type: string, object: object) =>
        request(app).post('/webhooks/stripe').set('stripe-signature', 'x').set('Content-Type', 'application/json').send(JSON.stringify({ type, data: { object } }));
    const trialEnd = Math.floor(daysAgo(-30).getTime() / 1000);

    it('el checkout guarda que está en prueba, sin tocar el significado de membershipStatus', async () => {
        const id = await business('nuevo', { sub: { membershipStatus: 'none' } });
        mockRetrieve.mockResolvedValue({ id: 'sub_1', status: 'trialing', trial_end: trialEnd, items: { data: [{}] } });
        const res = await webhook('checkout.session.completed', { metadata: { businessId: String(id), planType: 'monthly' }, subscription: 'sub_1' });
        expect(res.status).toBe(200);
        const sub = await SubscriptionModel.findOne({ businessId: id }).lean();
        expect(sub).toMatchObject({ membershipStatus: 'active', stripeStatus: 'trialing', trialEnd: new Date(trialEnd * 1000) });
    });

    it('al empezar a cobrar pasa a pagando, y al cancelarse, a cancelada', async () => {
        const id = await business('n', { sub: { stripeSubscriptionId: 'sub_1', stripeStatus: 'trialing' } });
        const saved = () => SubscriptionModel.findOne({ businessId: id }).lean();
        await webhook('customer.subscription.updated', { id: 'sub_1', status: 'active', trial_end: trialEnd, items: { data: [{}] }, cancel_at_period_end: false });
        expect(await saved()).toMatchObject({ membershipStatus: 'active', stripeStatus: 'active' });
        await webhook('customer.subscription.deleted', { id: 'sub_1', status: 'canceled', trial_end: null });
        expect(await saved()).toMatchObject({ membershipStatus: 'canceled', stripeStatus: 'canceled', trialEnd: null });
    });

    it('el script simula por defecto y solo guarda los dos campos', async () => {
        const subs = { a: 'trialing', b: 'active' } as Record<string, string>;
        for (const key of ['a', 'b', 'borrada', 'error']) await business(key, { sub: { stripeSubscriptionId: key } });
        await business('vida', { sub: { membershipStatus: 'lifetime' } });
        mockRetrieve.mockImplementation(async (id: string) => {
            if (id === 'borrada') throw Object.assign(new Error('x'), { code: 'resource_missing' });
            if (id === 'error') throw new Error('red');
            return { status: subs[id], trial_end: id === 'a' ? trialEnd : null };
        });
        const before = await SubscriptionModel.find().sort({ _id: 1 }).lean();

        const expected = { revisadas: 4, sinCambios: 0, porCambiar: 2, noExistenEnStripe: 1, conError: 1, estados: { trialing: 1, active: 1 } };
        expect(await backfillStripeStatus(false)).toEqual({ ...expected, guardadas: 0 });
        expect(await SubscriptionModel.find().sort({ _id: 1 }).lean()).toEqual(before);

        expect(await backfillStripeStatus(true)).toEqual({ ...expected, guardadas: 2 });
        const after = await SubscriptionModel.find().sort({ _id: 1 }).lean();
        expect(after[0]).toEqual({ ...before[0], stripeStatus: 'trialing', trialEnd: new Date(trialEnd * 1000) });
        expect(await backfillStripeStatus(true)).toMatchObject({ sinCambios: 2, porCambiar: 0 });
    });

    it('para guardar hay que nombrar la base conectada', () => {
        expect(checkTarget([], 'prod')).toBe(false);
        expect(checkTarget(['--apply', '--db=prod'], 'prod')).toBe(true);
        expect(() => checkTarget(['--apply'], 'prod')).toThrow('--db=prod');
        expect(() => checkTarget(['--apply', '--db=otra'], 'prod')).toThrow('--db=prod');
    });
});
