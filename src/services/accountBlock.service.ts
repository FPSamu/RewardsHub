/**
 * Bloqueo de clientes y negocios desde el panel de la plataforma.
 *
 * Bloquear surte efecto en la siguiente petición, porque cada una carga la
 * cuenta (auth.middleware). Repetir una petición no duplica nada, y sirve para
 * reintentar los cobros si Stripe falló.
 */
import mongoose from 'mongoose';
import { canPauseBilling } from '../helpers/subscriptionState';
import { IAccountBlock } from '../models/accountBlock.schema';
import { PlatformAuditLogModel } from '../models/platformAuditLog.model';
import { SubscriptionModel } from '../models/subscription.model';
import { AuditActor } from './featureFlag.service';
import { AccountType, accountModel } from './platformAccounts.service';
import { resetMetricsCache } from './platformMetrics.service';
import * as stripeService from './stripe.service';

type BlockActor = AuditActor & { reason: string };

/** Guarda o quita el bloqueo, cierra las sesiones y lo anota. false si la cuenta no existe. */
const setBlock = async (type: AccountType, id: string, blocked: boolean, actor: BlockActor): Promise<boolean> => {
    const model = accountModel(type);
    let found = false;
    await mongoose.connection.transaction(async (session) => {
        const doc = await model.findById(id, { block: 1 }).session(session).lean();
        found = Boolean(doc);
        if (!doc || Boolean(doc.block) === blocked) return;
        const block: IAccountBlock = { at: new Date(), reason: actor.reason, by: actor.adminUid };
        // Al desbloquear también se vacían: una renovación simultánea al bloqueo pudo dejar una sesión
        const closedSessions = { refreshTokens: [], rotatedRefreshTokens: [] };
        await model.updateOne(
            { _id: id },
            blocked ? { $set: { block, ...closedSessions } } : { $set: closedSessions, $unset: { block: 1 } },
            { session }
        );
        await PlatformAuditLogModel.create([{
            ...actor, action: blocked ? 'account.block' : 'account.unblock', targetType: type, targetId: id,
            before: { isBlocked: !blocked }, after: { isBlocked: blocked },
        }], { session });
    });
    resetMetricsCache();
    return found;
};

// ─── Cobros ───────────────────────────────────────────────────────────────────

/**
 * Pausa o reanuda los cobros. Devuelve false si Stripe falló.
 *
 * El estado pendiente se guarda antes de llamar a Stripe: si la respuesta se
 * pierde, la pausa pudo quedar hecha y al desbloquear hay que quitarla igual.
 */
const setBillingPause = async (businessId: string, paused: boolean, actor: BlockActor): Promise<boolean> => {
    const sub = await SubscriptionModel.findOne({ businessId }).lean();
    if (!sub || (paused ? !canPauseBilling(sub) || sub.billingPause === 'paused' : !sub.billingPause)) return true;

    if (canPauseBilling(sub)) {
        await SubscriptionModel.updateOne({ _id: sub._id }, { $set: { billingPause: paused ? 'pause_pending' : 'resume_pending' } });
        try {
            await (paused ? stripeService.pauseCollection : stripeService.resumeCollection)(sub.stripeSubscriptionId!);
        } catch (err: any) {
            console.error(`❌ [Block] Stripe no pudo ${paused ? 'pausar' : 'reanudar'} los cobros de ${businessId}:`, err?.message);
            return false;
        }
    }

    await mongoose.connection.transaction(async (session) => {
        const { modifiedCount } = await SubscriptionModel.updateOne(
            { _id: sub._id, billingPause: paused ? { $ne: 'paused' } : { $ne: null } },
            paused ? { $set: { billingPause: 'paused' } } : { $unset: { billingPause: 1 } },
            { session }
        );
        // Dos peticiones a la vez: solo la primera deja registro
        if (!modifiedCount) return;
        await PlatformAuditLogModel.create([{
            ...actor, action: paused ? 'billing.pause' : 'billing.resume', targetType: 'business', targetId: businessId,
            before: { isBillingPaused: !paused }, after: { isBillingPaused: paused },
        }], { session });
    });
    return true;
};

/** null si la cuenta no existe. `billingFailed`: el bloqueo quedó, pero Stripe no respondió. */
export const blockAccount = async (type: AccountType, id: string, pauseBilling: boolean, actor: BlockActor) => {
    if (!(await setBlock(type, id, true, actor))) return null;
    const ok = type !== 'business' || !pauseBilling || (await setBillingPause(id, true, actor));
    return { isBlocked: true, billingFailed: !ok };
};

export const unblockAccount = async (type: AccountType, id: string, actor: BlockActor) => {
    if (!(await setBlock(type, id, false, actor))) return null;
    const ok = type !== 'business' || (await setBillingPause(id, false, actor));
    return { isBlocked: false, billingFailed: !ok };
};

/** Facturas ya emitidas: la pausa no las detiene y Stripe puede reintentar cobrarlas. */
export const getOpenInvoices = async (businessId: string) => {
    const sub = await SubscriptionModel.findOne({ businessId }, { stripeCustomerId: 1 }).lean();
    if (!sub) return [];
    const { data } = await stripeService.listOpenInvoices(sub.stripeCustomerId);
    return data.map((invoice) => ({
        id: invoice.id,
        number: invoice.number,
        amount: invoice.amount_remaining / 100,
        currency: invoice.currency.toUpperCase(),
        createdAt: new Date(invoice.created * 1000),
        nextAttemptAt: invoice.next_payment_attempt ? new Date(invoice.next_payment_attempt * 1000) : null,
        url: stripeService.dashboardUrl(`invoices/${invoice.id}`),
    }));
};
