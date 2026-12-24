/**
 * Métricas de toda la plataforma para el panel (/platform-admin). Solo lectura.
 *
 * - Las cuentas internas (isInternal) no cuentan, salvo que se pida lo contrario.
 * - Los días empiezan a medianoche de la Ciudad de México.
 * - Todo se guarda 30 s en memoria.
 */
import { FilterQuery, Types } from 'mongoose';
import { addDays, calendarPeriods, DAY_MS, MEXICO_TZ, rollingPeriods } from '../helpers/mexicoTime';
import { SUBSCRIPTION_STATES, SubscriptionState, subscriptionState } from '../helpers/subscriptionState';
import { createTtlCache } from '../helpers/ttlCache';
import { BusinessModel } from '../models/business.model';
import { SubscriptionModel } from '../models/subscription.model';
import { SystemModel } from '../models/system.model';
import { ITransaction, TransactionModel } from '../models/transaction.model';
import { UserModel } from '../models/user.model';
import { getMonthlyIncome, MonthlyIncome } from './stripeIncome.service';

/** Un negocio está activo con una transacción en 7 días; un cliente, en 30. */
export const ACTIVE_BUSINESS_DAYS = 7;
export const ACTIVE_CUSTOMER_DAYS = 30;
export const IDLE_DAYS = 14;
const TRIAL_WARNING_DAYS = 7;
const SUMMARY_DAYS = 30;
const QUERY_TIMEOUT_MS = 20_000;

/** Los canjes se guardan como 'subtract'; 'redeem' existe en el modelo pero hoy no se usa. */
export const REDEEM_TYPES = ['subtract', 'redeem'];

const cache = createTtlCache<any>(30_000);
export const resetMetricsCache = cache.clear;

/** Guarda también cuándo se calculó, para "Actualizado hace X s". */
const cached = <T>(key: string, load: (now: Date) => Promise<T>): Promise<T & { generatedAt: Date }> =>
    cache.get(key, async () => {
        const generatedAt = new Date();
        return { ...(await load(generatedAt)), generatedAt };
    });

const internalIds = async () => {
    const [users, businesses] = await Promise.all([
        UserModel.distinct('_id', { isInternal: true }),
        BusinessModel.distinct('_id', { isInternal: true }),
    ]);
    return { users: users as Types.ObjectId[], businesses: businesses as Types.ObjectId[] };
};

/** Transacciones que cuentan para las métricas. */
const countedTransactions = async (includeInternal: boolean): Promise<FilterQuery<ITransaction>> => {
    if (includeInternal) return {};
    const { users, businesses } = await internalIds();
    return { userId: { $nin: users }, businessId: { $nin: businesses } };
};

// ─── Negocios ─────────────────────────────────────────────────────────────────

export interface BusinessOverview {
    id: string;
    name: string;
    email: string;
    googleUid?: string;
    createdAt: Date;
    isInternal: boolean;
    isBlocked: boolean;
    branches: number;
    hasSystem: boolean;
    subscription: SubscriptionState;
    trialEnd: Date | null;
    stripeCustomerId?: string;
    lastTransactionAt: Date | null;
    customers: number;
}

/**
 * Actividad por negocio. Las compras de prueba de un cliente interno no hacen
 * activo a un negocio real; dentro de un negocio interno sí se muestran.
 */
export const businessActivityMatch = async (): Promise<FilterQuery<ITransaction>> => {
    const { users, businesses } = await internalIds();
    return users.length ? { $or: [{ userId: { $nin: users } }, { businessId: { $in: businesses } }] } : {};
};

/** Todos los negocios con lo necesario para listas, avisos y embudo. */
export const getBusinessOverviews = async (includeInternal = false): Promise<BusinessOverview[]> => {
    const { list } = await cached(`overviews:${includeInternal}`, async () => {
        const [businesses, subscriptions, withSystem, activity] = await Promise.all([
            BusinessModel.find({}, { username: 1, email: 1, googleUid: 1, createdAt: 1, isInternal: 1, 'block.at': 1, 'locations._id': 1 })
                .sort({ createdAt: -1, _id: -1 }).lean(),
            SubscriptionModel.find({}, { businessId: 1, membershipStatus: 1, stripeStatus: 1, trialEnd: 1, stripeCustomerId: 1 }).lean(),
            SystemModel.distinct('businessId'),
            TransactionModel.aggregate([
                { $match: includeInternal ? {} : await businessActivityMatch() },
                { $group: { _id: { businessId: '$businessId', userId: '$userId' }, last: { $max: '$createdAt' } } },
                { $group: { _id: '$_id.businessId', customers: { $sum: 1 }, last: { $max: '$last' } } },
            ]).option({ maxTimeMS: QUERY_TIMEOUT_MS, allowDiskUse: true }),
        ]);
        const subs = new Map(subscriptions.map((s) => [String(s.businessId), s]));
        const systems = new Set(withSystem.map(String));
        const activityOf = new Map(activity.map((a) => [String(a._id), a]));
        return {
            list: businesses.map((b): BusinessOverview => {
                const id = String(b._id);
                const sub = subs.get(id);
                return {
                    id,
                    name: b.username,
                    email: b.email,
                    googleUid: b.googleUid,
                    createdAt: b.createdAt,
                    isInternal: b.isInternal === true,
                    isBlocked: Boolean(b.block),
                    branches: b.locations?.length ?? 0,
                    hasSystem: systems.has(id),
                    subscription: subscriptionState(sub),
                    trialEnd: sub?.trialEnd ?? null,
                    stripeCustomerId: sub?.stripeCustomerId,
                    lastTransactionAt: activityOf.get(id)?.last ?? null,
                    customers: activityOf.get(id)?.customers ?? 0,
                };
            }),
        };
    });
    return list;
};

const countedBusinesses = async (includeInternal: boolean) =>
    (await getBusinessOverviews(includeInternal)).filter((b) => includeInternal || !b.isInternal);

export const isActiveBusiness = (b: BusinessOverview, now: Date): boolean =>
    b.lastTransactionAt !== null && b.lastTransactionAt >= rollingPeriods(ACTIVE_BUSINESS_DAYS, now).current.$gte;

// ─── Resumen ──────────────────────────────────────────────────────────────────

interface Compared { value: number; previous: number }

export interface Summary {
    periodDays: number;
    activeBusinesses: Compared;
    activeCustomers: Compared;
    transactions: { given: Compared; redeemed: Compared };
    newBusinesses: Compared;
    subscriptions: Record<SubscriptionState, number>;
    income: MonthlyIncome | null;
    funnel: { step: string; count: number }[];
}

const countCustomers = async (match: FilterQuery<ITransaction>): Promise<number> => {
    const [row] = await TransactionModel.aggregate([
        { $match: match }, { $group: { _id: '$userId' } }, { $count: 'total' },
    ]).option({ maxTimeMS: QUERY_TIMEOUT_MS });
    return row?.total ?? 0;
};

const countTransactions = async (match: FilterQuery<ITransaction>) => {
    const [given, redeemed] = await Promise.all([
        TransactionModel.countDocuments({ ...match, type: 'add' }).maxTimeMS(QUERY_TIMEOUT_MS),
        TransactionModel.countDocuments({ ...match, type: { $in: REDEEM_TYPES } }).maxTimeMS(QUERY_TIMEOUT_MS),
    ]);
    return { given, redeemed };
};

export const getSummary = (includeInternal = false) =>
    cached(`summary:${includeInternal}`, async (now): Promise<Summary> => {
        const [businesses, match] = await Promise.all([countedBusinesses(includeInternal), countedTransactions(includeInternal)]);
        const known = new Set(businesses.map((b) => b.id));
        const week = rollingPeriods(ACTIVE_BUSINESS_DAYS, now);
        const month = rollingPeriods(ACTIVE_CUSTOMER_DAYS, now);
        const period = calendarPeriods(SUMMARY_DAYS, now);
        const createdIn = ({ $gte, $lte }: { $gte: Date; $lte: Date }) =>
            businesses.filter((b) => b.createdAt >= $gte && b.createdAt <= $lte).length;
        const count = (test: (b: BusinessOverview) => boolean) => businesses.filter(test).length;

        const [previousBusinesses, customers, previousCustomers, transactions, previousTransactions, income] = await Promise.all([
            TransactionModel.distinct('businessId', { ...match, createdAt: week.previous }),
            countCustomers({ ...match, createdAt: month.current }),
            countCustomers({ ...match, createdAt: month.previous }),
            countTransactions({ ...match, createdAt: period.current }),
            countTransactions({ ...match, createdAt: period.previous }),
            getMonthlyIncome(new Set(businesses.flatMap((b) => b.stripeCustomerId ?? []))),
        ]);

        return {
            periodDays: SUMMARY_DAYS,
            activeBusinesses: {
                value: count((b) => isActiveBusiness(b, now)),
                previous: previousBusinesses.filter((id) => known.has(String(id))).length,
            },
            activeCustomers: { value: customers, previous: previousCustomers },
            transactions: {
                given: { value: transactions.given, previous: previousTransactions.given },
                redeemed: { value: transactions.redeemed, previous: previousTransactions.redeemed },
            },
            newBusinesses: { value: createdIn(period.current), previous: createdIn(period.previous) },
            subscriptions: Object.fromEntries(
                SUBSCRIPTION_STATES.map((state) => [state, count((b) => b.subscription === state)])
            ) as Record<SubscriptionState, number>,
            income,
            funnel: [
                { step: 'registered', count: businesses.length },
                { step: 'branch', count: count((b) => b.branches > 0) },
                { step: 'system', count: count((b) => b.hasSystem) },
                { step: 'first_transaction', count: count((b) => b.lastTransactionAt !== null) },
                { step: 'ten_customers', count: count((b) => b.customers >= 10) },
                { step: 'paying', count: count((b) => b.subscription === 'paying') },
            ],
        };
    });

// ─── Serie por día ────────────────────────────────────────────────────────────

export const SERIES_DAYS = [7, 30, 90];

const byDay = { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: MEXICO_TZ } };

/** Puntos dados, canjes y ventas por día. La usa también el detalle de un negocio. */
export const transactionsByDay = async (match: FilterQuery<ITransaction>, days: number, now: Date) => {
    const { firstDay, current } = calendarPeriods(days, now);
    const rows = await TransactionModel.aggregate([
        { $match: { ...match, createdAt: current } },
        {
            $group: {
                _id: byDay,
                given: { $sum: { $cond: [{ $eq: ['$type', 'add'] }, 1, 0] } },
                redeemed: { $sum: { $cond: [{ $in: ['$type', REDEEM_TYPES] }, 1, 0] } },
                sales: { $sum: { $cond: [{ $eq: ['$type', 'add'] }, { $ifNull: ['$purchaseAmount', 0] }, 0] } },
                businesses: { $addToSet: '$businessId' },
                customers: { $addToSet: '$userId' },
            },
        },
        {
            $project: {
                given: 1, redeemed: 1, sales: 1,
                activeBusinesses: { $size: '$businesses' }, activeCustomers: { $size: '$customers' },
            },
        },
    ]).option({ maxTimeMS: QUERY_TIMEOUT_MS, allowDiskUse: true });
    const rowOf = new Map(rows.map((r) => [r._id, r]));
    return Array.from({ length: days }, (_, i) => {
        const date = addDays(firstDay, i);
        const row = rowOf.get(date);
        return {
            date,
            given: row?.given ?? 0,
            redeemed: row?.redeemed ?? 0,
            // Suma de decimales: sin redondear saldrían colas como 0.30000000000000004
            sales: Math.round((row?.sales ?? 0) * 100) / 100,
            activeBusinesses: row?.activeBusinesses ?? 0,
            activeCustomers: row?.activeCustomers ?? 0,
        };
    });
};

export const getTimeseries = (days: number, includeInternal = false) =>
    cached(`series:${days}:${includeInternal}`, async (now) => {
        const { current } = calendarPeriods(days, now);
        const accounts = includeInternal ? {} : { isInternal: { $ne: true } };
        const newByDay = async (model: typeof UserModel | typeof BusinessModel): Promise<Map<string, number>> => {
            const rows = await (model as typeof UserModel).aggregate([
                { $match: { ...accounts, createdAt: current } }, { $group: { _id: byDay, count: { $sum: 1 } } },
            ]).option({ maxTimeMS: QUERY_TIMEOUT_MS });
            return new Map(rows.map((r) => [r._id, r.count]));
        };
        const [series, newBusinesses, newCustomers] = await Promise.all([
            transactionsByDay(await countedTransactions(includeInternal), days, now),
            newByDay(BusinessModel),
            newByDay(UserModel),
        ]);
        return {
            days: series.map((d) => ({
                ...d,
                newBusinesses: newBusinesses.get(d.date) ?? 0,
                newCustomers: newCustomers.get(d.date) ?? 0,
            })),
        };
    });

// ─── Negocios que necesitan atención ──────────────────────────────────────────

export type AttentionReason =
    | { type: 'payment_failed' }
    | { type: 'trial_ending'; trialEnd: Date }
    | { type: 'idle'; lastTransactionAt: Date | null }
    | { type: 'setup'; missing: ('branch' | 'system')[] };

const PRIORITY: AttentionReason['type'][] = ['payment_failed', 'trial_ending', 'idle', 'setup'];

export const attentionReasons = (b: BusinessOverview, now: Date): AttentionReason[] => {
    const reasons: AttentionReason[] = [];
    if (b.subscription === 'past_due') reasons.push({ type: 'payment_failed' });

    if (b.subscription === 'trial' && b.trialEnd) {
        const left = b.trialEnd.getTime() - now.getTime();
        if (left >= 0 && left <= TRIAL_WARNING_DAYS * DAY_MS) reasons.push({ type: 'trial_ending', trialEnd: b.trialEnd });
    }

    const missing = [...(b.branches ? [] : ['branch' as const]), ...(b.hasSystem ? [] : ['system' as const])];
    // 'unknown' también está en prueba o pagando. Un negocio recién registrado aún no lleva 14 días sin uso
    const usingPlan = ['paying', 'trial', 'unknown'].includes(b.subscription);
    const since = b.lastTransactionAt ?? b.createdAt;
    if (usingPlan && now.getTime() - since.getTime() >= IDLE_DAYS * DAY_MS) {
        reasons.push({ type: 'idle', lastTransactionAt: b.lastTransactionAt });
    }
    if (missing.length && b.subscription !== 'canceled') reasons.push({ type: 'setup', missing });
    return reasons;
};

export const getAttention = (includeInternal = false) =>
    cached(`attention:${includeInternal}`, async (now) => {
        const rows = (await countedBusinesses(includeInternal))
            .map((b) => ({ id: b.id, name: b.name, createdAt: b.createdAt, reasons: attentionReasons(b, now) }))
            .filter((row) => row.reasons.length > 0)
            // Primero lo urgente; dentro de cada motivo, los más nuevos (ya vienen en ese orden)
            .sort((a, b) => PRIORITY.indexOf(a.reasons[0].type) - PRIORITY.indexOf(b.reasons[0].type));
        return { total: rows.length, items: rows.slice(0, 50) };
    });
