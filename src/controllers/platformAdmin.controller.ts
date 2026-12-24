import { Request, Response } from 'express';
import { Model } from 'mongoose';
import { parseFlagChanges, parseNewFlag } from '../helpers/flagInput';
import { PanelInputError } from '../helpers/panelInput';
import { FlagDefinition } from '../models/featureFlag.model';
import { BusinessModel } from '../models/business.model';
import { UserModel } from '../models/user.model';
import * as flagService from '../services/featureFlag.service';

const actor = (req: Request, reason?: string): flagService.AuditActor => ({
    adminUid: req.platformAdmin!.uid,
    ip: req.ip,
    reason,
});

/** Un id mal copiado no fallaría: la función quedaría apagada sin explicación. */
const assertAccountsExist = async ({ userIds, businessIds }: Partial<FlagDefinition>) => {
    const check = async (model: Model<any>, ids: string[] | undefined, label: string) => {
        if (!ids?.length) return;
        const found = new Set((await model.find({ _id: { $in: ids } }, { _id: 1 }).lean()).map((d: any) => String(d._id)));
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length) throw new PanelInputError(`No existe ${label} con id ${missing.slice(0, 3).join(', ')}`);
    };
    await Promise.all([check(UserModel, userIds, 'un cliente'), check(BusinessModel, businessIds, 'un negocio')]);
};

/** Traduce los errores esperados; el resto llega a asyncHandler como 500. */
const respond = async (res: Response, status: number, run: () => Promise<FlagDefinition>) => {
    try {
        return res.status(status).json({ flag: await run() });
    } catch (err: any) {
        if (err instanceof PanelInputError) return res.status(400).json({ message: err.message });
        if (err instanceof flagService.FlagError) return res.status(err.status).json({ message: err.message });
        // Dos altas simultáneas con la misma clave
        if (err?.code === 11000) return res.status(409).json({ message: 'Ya existe una función con esa clave' });
        throw err;
    }
};

/**
 * GET /platform-admin/session — confirma el acceso.
 * `ip` y `forwardedFor` sirven para comprobar TRUST_PROXY_HOPS desde el panel.
 */
export const getSession = (req: Request, res: Response) => {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '');
    return res.json({
        uid: req.platformAdmin!.uid,
        ip: req.ip,
        forwardedFor: forwarded.split(',').map((ip) => ip.trim()).filter(Boolean),
    });
};

export const listFlags = async (_req: Request, res: Response) =>
    res.json({ flags: await flagService.listFlags() });

export const createFlag = (req: Request, res: Response) =>
    respond(res, 201, async () => {
        const { flag, reason } = parseNewFlag(req.body);
        await assertAccountsExist(flag);
        return flagService.createFlag(flag, actor(req, reason));
    });

export const updateFlag = (req: Request, res: Response) =>
    respond(res, 200, async () => {
        const { changes, reason } = parseFlagChanges(req.body);
        await assertAccountsExist(changes);
        return flagService.updateFlag(req.params.key, changes, actor(req, reason));
    });
