/**
 * Clientes, negocios y registro del panel de la plataforma (/platform-admin).
 *
 * Cada respuesta se arma con una lista explícita de campos: los documentos
 * guardan hashes, sesiones y tokens que nunca deben salir.
 */
import mongoose, { FilterQuery, Model } from 'mongoose';
import { rollingPeriods } from '../helpers/mexicoTime';
import { searchRegex } from '../helpers/searchText';
import { canPauseBilling, SubscriptionState, subscriptionState } from '../helpers/subscriptionState';
import { IAccountBlock } from '../models/accountBlock.schema';
import { BusinessModel } from '../models/business.model';
import { EmailLogModel, EmailResult, IEmailLog } from '../models/emailLog.model';
import { HomeCardModel } from '../models/homeCard.model';
import { IPlatformAuditLog, PlatformAuditLogModel } from '../models/platformAuditLog.model';
import { PushLogModel } from '../models/pushLog.model';
import { SubscriptionModel } from '../models/subscription.model';
import { SystemModel } from '../models/system.model';
import { ITransaction, TransactionModel } from '../models/transaction.model';
import { IUser, UserModel } from '../models/user.model';
import { UserPointsModel } from '../models/userPoints.model';
import { AuditActor } from './featureFlag.service';
import { getEmailVerification } from './firebase.service';
import { dashboardUrl } from './stripe.service';
import {
    ACTIVE_BUSINESS_DAYS, businessActivityMatch, BusinessOverview, getBusinessOverviews, isActiveBusiness,
    REDEEM_TYPES, resetMetricsCache, transactionsByDay,
} from './platformMetrics.service';

export const PAGE_SIZE = 50;
export const ACTIVITY_FILTERS = ['active', 'inactive', 'never'] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

const DETAIL_DAYS = 30;
const LATEST_TRANSACTIONS = 20;

const page = <T>(items: T[], total: number, number: number) => ({ items, total, page: number, pageSize: PAGE_SIZE });

// ─── Negocios ─────────────────────────────────────────────────────────────────

const matchesActivity = (b: BusinessOverview, filter: ActivityFilter, now: Date): boolean => {
    if (filter === 'never') return b.lastTransactionAt === null;
    if (filter === 'active') return isActiveBusiness(b, now);
    return b.lastTransactionAt !== null && !isActiveBusiness(b, now);
};

export const listBusinesses = async (query: {
    q?: string; subscription?: SubscriptionState; activity?: ActivityFilter; page: number;
}) => {
    const now = new Date();
    const regex = query.q ? searchRegex(query.q) : null;
    const found = (await getBusinessOverviews()).filter((b) =>
        (!regex || regex.test(b.name) || regex.test(b.email))
        && (!query.subscription || b.subscription === query.subscription)
        && (!query.activity || matchesActivity(b, query.activity, now)));

    const rows = found.slice((query.page - 1) * PAGE_SIZE, query.page * PAGE_SIZE);
    const verification = await getEmailVerification(rows);
    return page(rows.map((b) => ({
        id: b.id,
        name: b.name,
        email: b.email,
        emailVerification: verification.get(b.id),
        createdAt: b.createdAt,
        isInternal: b.isInternal,
        isBlocked: b.isBlocked,
        subscription: b.subscription,
        trialEnd: b.trialEnd,
        lastTransactionAt: b.lastTransactionAt,
        customers: b.customers,
    })), found.length, query.page);
};

const toBlock = (block?: IAccountBlock | null) => (block ? { at: block.at, reason: block.reason, by: block.by } : null);

export const getBusiness = async (id: string) => {
    const business = await BusinessModel.findById(id, {
        username: 1, email: 1, googleUid: 1, status: 1, createdAt: 1, timezone: 1, isInternal: 1, block: 1, locations: 1,
    }).lean();
    if (!business) return null;

    const now = new Date();
    const match: FilterQuery<ITransaction> = { businessId: business._id, ...(await businessActivityMatch()) };
    const [subscription, systems, series, totals, customers, verification] = await Promise.all([
        SubscriptionModel.findOne({ businessId: business._id }).lean(),
        SystemModel.find({ businessId: business._id }, { name: 1, type: 1, isActive: 1 }).sort({ createdAt: 1 }).lean(),
        transactionsByDay(match, DETAIL_DAYS, now),
        TransactionModel.aggregate([
            { $match: match },
            {
                $group: {
                    _id: null,
                    given: { $sum: { $cond: [{ $eq: ['$type', 'add'] }, 1, 0] } },
                    redeemed: { $sum: { $cond: [{ $in: ['$type', REDEEM_TYPES] }, 1, 0] } },
                    sales: { $sum: { $cond: [{ $eq: ['$type', 'add'] }, { $ifNull: ['$purchaseAmount', 0] }, 0] } },
                    last: { $max: '$createdAt' },
                },
            },
        ]),
        TransactionModel.distinct('userId', match),
        getEmailVerification([{ id, email: business.email, googleUid: business.googleUid }]),
    ]);
    const total = totals[0];

    return {
        id,
        name: business.username,
        email: business.email,
        emailVerification: verification.get(id),
        status: business.status,
        createdAt: business.createdAt,
        timezone: business.timezone,
        isInternal: business.isInternal === true,
        block: toBlock(business.block),
        isActive: Boolean(total && total.last >= rollingPeriods(ACTIVE_BUSINESS_DAYS, now).current.$gte),
        branches: (business.locations ?? []).map((l) => ({
            id: String(l._id), name: l.name ?? null, address: l.formattedAddress || l.address, isMain: l.isMain === true,
        })),
        subscription: {
            state: subscriptionState(subscription),
            planType: subscription?.planType ?? null,
            trialEnd: subscription?.trialEnd ?? null,
            currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
            cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
            canPauseBilling: canPauseBilling(subscription),
            billingPause: subscription?.billingPause ?? null,
            stripeUrl: subscription ? dashboardUrl(`customers/${encodeURIComponent(subscription.stripeCustomerId)}`) : null,
        },
        systems: systems.map((s) => ({ id: String(s._id), name: s.name, type: s.type, isActive: s.isActive })),
        customers: customers.length,
        lastTransactionAt: total?.last ?? null,
        totals: {
            given: total?.given ?? 0,
            redeemed: total?.redeemed ?? 0,
            sales: Math.round((total?.sales ?? 0) * 100) / 100,
        },
        days: series.map(({ date, given, redeemed, sales }) => ({ date, given, redeemed, sales })),
    };
};

// ─── Clientes ─────────────────────────────────────────────────────────────────

const CUSTOMER_FIELDS = { username: 1, email: 1, googleUid: 1, createdAt: 1, isInternal: 1, block: 1, fcmToken: 1 } as const;

const toCustomer = (user: Pick<IUser, '_id' | 'username' | 'email' | 'createdAt' | 'isInternal' | 'block' | 'fcmToken'>) => ({
    id: String(user._id),
    name: user.username,
    email: user.email,
    createdAt: user.createdAt,
    isInternal: user.isInternal === true,
    isBlocked: Boolean(user.block),
    // Solo si existe: el token permitiría mandarle notificaciones
    pushRegistered: Boolean(user.fcmToken),
});

const toFirebaseAccount = (user: Pick<IUser, '_id' | 'email' | 'googleUid'>) =>
    ({ id: String(user._id), email: user.email, googleUid: user.googleUid });

export const listCustomers = async (query: { q?: string; page: number }) => {
    const regex = query.q ? searchRegex(query.q) : null;
    const filter: FilterQuery<IUser> = regex ? { $or: [{ username: regex }, { email: regex }] } : {};
    const [users, total] = await Promise.all([
        UserModel.find(filter, CUSTOMER_FIELDS)
            .sort({ createdAt: -1, _id: -1 }).skip((query.page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
        UserModel.countDocuments(filter),
    ]);
    const [verification, activity] = await Promise.all([
        getEmailVerification(users.map(toFirebaseAccount)),
        TransactionModel.aggregate([
            { $match: { userId: { $in: users.map((u) => u._id) } } },
            { $group: { _id: '$userId', last: { $max: '$createdAt' } } },
        ]),
    ]);
    const last = new Map(activity.map((a) => [String(a._id), a.last]));
    return page(users.map((u) => ({
        ...toCustomer(u),
        emailVerification: verification.get(String(u._id)),
        lastTransactionAt: last.get(String(u._id)) ?? null,
    })), total, query.page);
};

/** Contiene datos personales: cada consulta queda en el registro, y sin registro no hay respuesta. */
export const getCustomer = async (id: string, actor: AuditActor) => {
    const user = await UserModel.findById(id, CUSTOMER_FIELDS).lean();
    if (!user) return null;
    await PlatformAuditLogModel.create({ ...actor, action: 'customer.view', targetType: 'customer', targetId: id });

    const [points, transactions, verification] = await Promise.all([
        UserPointsModel.findOne({ userId: user._id }, { businessPoints: 1 }).lean(),
        TransactionModel.find({ userId: user._id }).sort({ createdAt: -1 }).limit(LATEST_TRANSACTIONS).lean(),
        getEmailVerification([toFirebaseAccount(user)]),
    ]);
    const visited = points?.businessPoints ?? [];
    const names = await namesOf(BusinessModel, visited.map((p) => String(p.businessId)));

    return {
        ...toCustomer(user),
        block: toBlock(user.block),
        emailVerification: verification.get(id),
        businesses: visited
            .map((p) => ({
                id: String(p.businessId),
                name: names.get(String(p.businessId)) ?? null,
                points: p.points,
                stamps: p.stamps,
                lastVisit: p.lastVisit,
            }))
            .sort((a, b) => new Date(b.lastVisit).getTime() - new Date(a.lastVisit).getTime()),
        transactions: transactions.map((t) => ({
            id: String(t._id),
            createdAt: t.createdAt,
            businessId: String(t.businessId),
            businessName: t.businessName,
            type: t.type === 'add' ? 'given' : 'redeemed',
            points: t.totalPointsChange,
            stamps: t.totalStampsChange,
            purchaseAmount: t.purchaseAmount ?? null,
        })),
    };
};

// ─── Cuentas internas ─────────────────────────────────────────────────────────

export const ACCOUNT_TYPES = ['customer', 'business'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const accountModel = (type: AccountType) =>
    (type === 'customer' ? UserModel : BusinessModel) as unknown as Model<{ isInternal?: boolean; block?: IAccountBlock | null }>;

/** El cambio y su registro van en una transacción. false si la cuenta no existe. */
export const setInternal = async (type: AccountType, id: string, isInternal: boolean, actor: AuditActor): Promise<boolean> => {
    const model = accountModel(type);
    let found = false;
    await mongoose.connection.transaction(async (session) => {
        const doc = await model.findById(id, { isInternal: 1 }).session(session).lean();
        found = Boolean(doc);
        const before = doc?.isInternal === true;
        if (!doc || before === isInternal) return;
        await model.updateOne({ _id: id }, { $set: { isInternal } }, { session });
        await PlatformAuditLogModel.create([{
            ...actor, action: 'account.internal', targetType: type, targetId: id,
            before: { isInternal: before }, after: { isInternal },
        }], { session });
    });
    resetMetricsCache();
    return found;
};

// ─── Registro ─────────────────────────────────────────────────────────────────

const namesOf = async (model: Model<any>, ids: string[], field = 'username'): Promise<Map<string, string>> => {
    if (!ids.length) return new Map();
    const docs = await model.find({ _id: { $in: ids } }, { [field]: 1 }).lean();
    return new Map(docs.map((d: any) => [String(d._id), d[field]]));
};

/** Solo los campos que cambiaron. */
const changesOf = ({ before, after }: Pick<IPlatformAuditLog, 'before' | 'after'>) => {
    const from = (before ?? {}) as Record<string, unknown>;
    const to = (after ?? {}) as Record<string, unknown>;
    return [...new Set([...Object.keys(from), ...Object.keys(to)])]
        .filter((field) => JSON.stringify(from[field]) !== JSON.stringify(to[field]))
        .map((field) => ({ field, before: from[field] ?? null, after: to[field] ?? null }));
};

export const listAudit = async (number: number) => {
    const [logs, total] = await Promise.all([
        PlatformAuditLogModel.find().sort({ createdAt: -1, _id: -1 }).skip((number - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
        PlatformAuditLogModel.countDocuments(),
    ]);
    const idsOf = (type: string) => logs.filter((l) => l.targetType === type).map((l) => l.targetId);
    const [customer, business, homeCard] = await Promise.all([
        namesOf(UserModel, idsOf('customer')), namesOf(BusinessModel, idsOf('business')), namesOf(HomeCardModel, idsOf('homeCard'), 'title'),
    ]);
    const names: Record<string, Map<string, string>> = { customer, business, homeCard };
    return page(logs.map((l) => ({
        id: String(l._id),
        createdAt: l.createdAt,
        action: l.action,
        targetType: l.targetType,
        targetId: l.targetId,
        targetName: names[l.targetType]?.get(l.targetId) ?? null,
        reason: l.reason ?? null,
        ip: l.ip ?? null,
        changes: changesOf(l),
    })), total, number);
};

// ─── Historial de correos y notificaciones ────────────────────────────────────

export const listEmails = async (query: { q?: string; result?: EmailResult; page: number }) => {
    const filter: FilterQuery<IEmailLog> = {
        ...(query.q && { recipient: searchRegex(query.q) }),
        ...(query.result && { result: query.result }),
    };
    const [logs, total] = await Promise.all([
        EmailLogModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip((query.page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
        EmailLogModel.countDocuments(filter),
    ]);
    return page(logs.map((l) => ({
        id: String(l._id),
        createdAt: l.createdAt,
        type: l.type,
        recipient: l.recipient,
        accountType: l.accountType,
        accountId: l.accountId ? String(l.accountId) : null,
        result: l.result,
        errorCode: l.errorCode ?? null,
    })), total, query.page);
};

export const listPushes = async (number: number) => {
    const [logs, total] = await Promise.all([
        PushLogModel.find().sort({ createdAt: -1, _id: -1 }).skip((number - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean(),
        PushLogModel.countDocuments(),
    ]);
    const names = await namesOf(BusinessModel, logs.filter((l) => l.businessId).map((l) => String(l.businessId)));
    return page(logs.map((l) => ({
        id: String(l._id),
        createdAt: l.createdAt,
        type: l.type,
        title: l.title ?? null,
        body: l.body ?? null,
        businessId: l.businessId ? String(l.businessId) : null,
        businessName: names.get(String(l.businessId)) ?? null,
        accepted: l.accepted,
        failed: l.failed,
    })), total, number);
};
