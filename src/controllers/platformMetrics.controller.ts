import { Request, Response } from 'express';
import { SUBSCRIPTION_STATES } from '../helpers/subscriptionState';
import { EMAIL_RESULTS } from '../models/emailLog.model';
import * as accounts from '../services/platformAccounts.service';
import * as metrics from '../services/platformMetrics.service';

export const badRequest = (res: Response, message: string) => res.status(400).json({ message });
export const notFound = (res: Response) => res.status(404).json({ message: 'No existe esa cuenta' });

export const isId = (value: string) => /^[0-9a-f]{24}$/i.test(value);
const includeInternal = (req: Request) => req.query.includeInternal === 'true';

/** Página desde 1; lo que no sea un número válido cuenta como la primera. */
const pageOf = (req: Request): number => {
    const page = Number(req.query.page);
    return Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1;
};

/** Express convierte ?q[a]=b en un objeto: aquí solo vale texto. */
const searchOf = (req: Request): string | undefined =>
    (typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '') || undefined;

/** La antigüedad va en milisegundos y no como fecha: el reloj del navegador puede estar mal. */
const withAge = <T extends { generatedAt: Date }>({ generatedAt, ...data }: T) =>
    ({ ...data, ageMs: Date.now() - generatedAt.getTime() });

export const summary = async (req: Request, res: Response) =>
    res.json(withAge(await metrics.getSummary(includeInternal(req))));

export const attention = async (req: Request, res: Response) =>
    res.json(withAge(await metrics.getAttention(includeInternal(req))));

export const timeseries = async (req: Request, res: Response) => {
    const days = Number(req.query.days ?? 30);
    if (!metrics.SERIES_DAYS.includes(days)) return badRequest(res, 'El periodo debe ser de 7, 30 o 90 días');
    return res.json(withAge(await metrics.getTimeseries(days, includeInternal(req))));
};

export const listBusinesses = async (req: Request, res: Response) => {
    const subscription = SUBSCRIPTION_STATES.find((s) => s === req.query.subscription);
    if (req.query.subscription && !subscription) return badRequest(res, 'El filtro de suscripción no es válido');
    const activity = accounts.ACTIVITY_FILTERS.find((a) => a === req.query.activity);
    if (req.query.activity && !activity) return badRequest(res, 'El filtro de actividad no es válido');
    return res.json(await accounts.listBusinesses({ q: searchOf(req), subscription, activity, page: pageOf(req) }));
};

export const getBusiness = async (req: Request, res: Response) => {
    const business = isId(req.params.id) ? await accounts.getBusiness(req.params.id) : null;
    return business ? res.json({ business }) : notFound(res);
};

export const listCustomers = async (req: Request, res: Response) =>
    res.json(await accounts.listCustomers({ q: searchOf(req), page: pageOf(req) }));

export const getCustomer = async (req: Request, res: Response) => {
    const actor = { adminUid: req.platformAdmin!.uid, ip: req.ip };
    const customer = isId(req.params.id) ? await accounts.getCustomer(req.params.id, actor) : null;
    return customer ? res.json({ customer }) : notFound(res);
};

export const setInternal = async (req: Request, res: Response) => {
    const type = accounts.ACCOUNT_TYPES.find((t) => t === req.params.type);
    if (!type || !isId(req.params.id)) return notFound(res);
    const { isInternal, reason } = req.body ?? {};
    if (typeof isInternal !== 'boolean') return badRequest(res, 'isInternal debe ser verdadero o falso');
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 300)) {
        return badRequest(res, 'El motivo admite hasta 300 caracteres');
    }
    const actor = { adminUid: req.platformAdmin!.uid, ip: req.ip, reason: reason?.trim() || undefined };
    return (await accounts.setInternal(type, req.params.id, isInternal, actor)) ? res.json({ isInternal }) : notFound(res);
};

export const listAudit = async (req: Request, res: Response) => res.json(await accounts.listAudit(pageOf(req)));

export const listEmails = async (req: Request, res: Response) => {
    const result = EMAIL_RESULTS.find((r) => r === req.query.result);
    if (req.query.result && !result) return badRequest(res, 'El filtro de resultado no es válido');
    return res.json(await accounts.listEmails({ q: searchOf(req), result, page: pageOf(req) }));
};

export const listPushes = async (req: Request, res: Response) => res.json(await accounts.listPushes(pageOf(req)));
