/**
 * Ingreso mensual de RewardsHub, directo de Stripe: planes mensuales más un
 * doceavo de los anuales, con descuentos y sin pruebas gratis.
 */
import Stripe from 'stripe';
import { createTtlCache } from '../helpers/ttlCache';
import { stripe } from './stripe.service';

export interface MonthlyIncome {
    /** Un renglón por moneda, en unidades (no centavos). */
    amounts: { currency: string; amount: number }[];
    /** Suscripciones activas a las que un cupón deja en cero: Stripe no les cobra. */
    free: number;
}

const MONTHS_PER: Record<string, number> = { month: 1, year: 12, week: 12 / 52, day: 12 / 365 };

/** Centavos al mes de una suscripción, con sus descuentos vigentes. */
export const monthlyCents = (sub: Stripe.Subscription, now = Date.now()): number => {
    const perMonth = (cents: number, recurring?: Stripe.Price.Recurring | null) =>
        cents / ((MONTHS_PER[recurring?.interval ?? 'month'] ?? 1) * (recurring?.interval_count ?? 1));

    let cents = sub.items.data.reduce(
        (sum, item) => sum + perMonth((item.price.unit_amount ?? 0) * (item.quantity ?? 1), item.price.recurring), 0
    );
    for (const discount of sub.discounts ?? []) {
        if (typeof discount === 'string' || (discount.end && discount.end * 1000 <= now)) continue;
        const coupon = discount.source?.coupon;
        // Los de una sola vez no cambian lo que se cobra cada mes
        if (!coupon || typeof coupon === 'string' || coupon.duration === 'once') continue;
        if (coupon.percent_off) cents *= 1 - coupon.percent_off / 100;
        // amount_off se descuenta de cada factura, no de cada mes
        else if (coupon.amount_off) cents -= perMonth(coupon.amount_off, sub.items.data[0]?.price.recurring);
    }
    return Math.max(0, cents);
};

const cache = createTtlCache<Stripe.Subscription[]>(10 * 60 * 1000);
export const resetIncomeCache = cache.clear;

const activeSubscriptions = () => cache.get('active', () =>
    stripe.subscriptions
        .list(
            { status: 'active', limit: 100, expand: ['data.discounts.source.coupon'] },
            { timeout: 10_000, maxNetworkRetries: 1 }
        )
        .autoPagingToArray({ limit: 10_000 }));

/** Solo cuenta a esos clientes de Stripe. null si Stripe no responde. */
export const getMonthlyIncome = async (stripeCustomerIds: Set<string>): Promise<MonthlyIncome | null> => {
    let subscriptions: Stripe.Subscription[];
    try {
        subscriptions = await activeSubscriptions();
    } catch (err: any) {
        console.error('[Stripe] No se pudo leer el ingreso mensual:', err?.code || err?.message);
        return null;
    }
    const totals = new Map<string, number>();
    let free = 0;
    for (const sub of subscriptions) {
        const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
        // Con los cobros pausados sigue 'active' en Stripe, pero no paga
        if (!stripeCustomerIds.has(customerId) || sub.pause_collection) continue;
        const cents = monthlyCents(sub);
        if (cents === 0) free++;
        totals.set(sub.currency, (totals.get(sub.currency) ?? 0) + cents);
    }
    return {
        amounts: [...totals].map(([currency, cents]) => ({ currency: currency.toUpperCase(), amount: Math.round(cents) / 100 })),
        free,
    };
};
