import { Request, Response } from 'express';
import { isBlocked } from '../helpers/accountBlock';
import { BusinessModel } from '../models/business.model';
import * as blocks from '../services/accountBlock.service';
import { PinEmailError, sendTemporaryPin } from '../services/adminPin.service';
import { ACCOUNT_TYPES } from '../services/platformAccounts.service';
import { badRequest, isId, notFound } from './platformMetrics.controller';

const setBlocked = (blocked: boolean) => async (req: Request, res: Response) => {
    const type = ACCOUNT_TYPES.find((t) => t === req.params.type);
    const { id } = req.params;
    if (!type || !isId(id)) return notFound(res);

    const { reason, pauseBilling } = req.body ?? {};
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text || text.length > 300) return badRequest(res, 'Escribe un motivo de hasta 300 caracteres');
    if (pauseBilling !== undefined && typeof pauseBilling !== 'boolean') {
        return badRequest(res, 'pauseBilling debe ser verdadero o falso');
    }

    const actor = { adminUid: req.platformAdmin!.uid, ip: req.ip, reason: text };
    const result = blocked
        ? await blocks.blockAccount(type, id, pauseBilling === true, actor)
        : await blocks.unblockAccount(type, id, actor);
    return result ? res.json(result) : notFound(res);
};

export const block = setBlocked(true);
export const unblock = setBlocked(false);

export const openInvoices = async (req: Request, res: Response) => {
    if (!isId(req.params.id)) return notFound(res);
    try {
        return res.json({ invoices: await blocks.getOpenInvoices(req.params.id) });
    } catch (err: any) {
        console.error('❌ [Block] No se pudieron leer las facturas:', err?.message);
        return res.status(502).json({ message: 'No se pudieron consultar las facturas en Stripe' });
    }
};

export const temporaryPin = async (req: Request, res: Response) => {
    const { id } = req.params;
    if (!isId(id)) return notFound(res);
    if (await isBlocked(BusinessModel, id)) {
        return res.status(409).json({ message: 'El negocio está bloqueado y no podría usar el PIN' });
    }
    try {
        const email = await sendTemporaryPin(id, { adminUid: req.platformAdmin!.uid, ip: req.ip });
        return email ? res.json({ email }) : notFound(res);
    } catch (err) {
        if (!(err instanceof PinEmailError)) throw err;
        console.error('❌ [AdminPin] No se pudo enviar el PIN temporal:', err.message);
        return res.status(502).json({ message: 'No se pudo enviar el correo. El PIN anterior sigue funcionando.' });
    }
};
