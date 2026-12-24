import { Response } from 'express';
import { isValidObjectId, Model } from 'mongoose';

/** Filtro de Mongo: `null` también incluye a las cuentas que no tienen el campo. */
export const NOT_BLOCKED = { block: null };

/** ¿La cuenta existe y está bloqueada? */
export const isBlocked = async (model: Model<any>, id: string): Promise<boolean> =>
    isValidObjectId(id) && Boolean(await model.exists({ _id: String(id), block: { $ne: null } }));

/** El correo público de la página, el mismo que usan los envíos si no hay otro configurado. */
const supportEmail = () => process.env.SUPPORT_EMAIL || 'rewardshubplat@gmail.com';

/**
 * Respuesta a una cuenta bloqueada: 401 en cualquier petición con sesión (la web
 * y las apps intentan renovarla) y 403 al renovar o entrar (cierran la sesión).
 *
 * El texto no puede contener las letras "pin": la web toma todo 403 que las
 * tenga como un PIN de administrador vencido.
 */
export const rejectBlockedAccount = (res: Response, status: 401 | 403) =>
    res.status(status).json({
        code: 'ACCOUNT_BLOCKED',
        message: `Tu cuenta está suspendida. Escríbenos a ${supportEmail()}.`,
    });

/** Lo que ve el cajero. Otro código, para que nadie lo confunda con su propia cuenta. */
export const rejectBlockedCustomer = (res: Response) =>
    res.status(403).json({ code: 'CUSTOMER_BLOCKED', message: 'Esta cuenta está suspendida' });
