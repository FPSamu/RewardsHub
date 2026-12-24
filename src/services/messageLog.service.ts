/**
 * Historial de correos y notificaciones. Guardarlo nunca interrumpe un envío:
 * si falla, solo queda en la consola.
 */
import { Model } from 'mongoose';
import { BusinessModel } from '../models/business.model';
import { EmailLogModel, IEmailLog } from '../models/emailLog.model';
import { IPushLog, PushLogModel } from '../models/pushLog.model';
import { UserModel } from '../models/user.model';

/** Lo que cada correo debe decir de sí mismo para el historial. */
export type EmailInfo = Pick<IEmailLog, 'type' | 'accountType'>;

const errorCodeOf = (error: any): string =>
    [error?.code, error?.responseCode].filter(Boolean).join(' ').slice(0, 50) || 'UNKNOWN';

/** Sin `error`, el servidor de correo lo aceptó. */
export const logEmail = async (to: string, info: EmailInfo, error?: unknown): Promise<void> => {
    try {
        const recipient = String(to).trim().toLowerCase().slice(0, 320);
        const model = (info.accountType === 'customer' ? UserModel : BusinessModel) as unknown as Model<{ email: string }>;
        const account = await model.findOne({ email: recipient }, { _id: 1 }).lean();
        await EmailLogModel.create({
            ...info,
            recipient,
            accountId: account?._id ?? null,
            ...(error ? { result: 'failed', errorCode: errorCodeOf(error) } : { result: 'accepted' }),
        });
    } catch (err: any) {
        console.error('[EmailLog] No se pudo guardar:', err?.message);
    }
};

/** Un envío que no llegó a ningún teléfono no deja registro. */
export const logPush = async (push: Pick<IPushLog, 'type' | 'accepted' | 'failed'> & {
    businessId?: string; title?: string; body?: string;
}): Promise<void> => {
    if (!push.accepted && !push.failed) return;
    try {
        await PushLogModel.create(push);
    } catch (err: any) {
        console.error('[PushLog] No se pudo guardar:', err?.message);
    }
};
