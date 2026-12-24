import { ISubscription } from '../models/subscription.model';

export const SUBSCRIPTION_STATES = ['paying', 'trial', 'past_due', 'lifetime', 'canceled', 'none', 'unknown'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

/**
 * Estado real de una suscripción.
 *
 * membershipStatus no basta: el webhook guarda las pruebas gratis como 'active'.
 * 'unknown' es una suscripción activa de la que aún no sabemos si está en prueba
 * o pagando; se completa con `npm run backfill-stripe-status`.
 */
export const subscriptionState = (
    sub?: Pick<ISubscription, 'membershipStatus' | 'stripeStatus'> | null
): SubscriptionState => {
    if (!sub) return 'none';
    if (sub.membershipStatus === 'lifetime') return 'lifetime';
    switch (sub.stripeStatus) {
        case 'active': return 'paying';
        case 'trialing': return 'trial';
        case 'past_due':
        case 'unpaid': return 'past_due';
        case 'canceled':
        case 'incomplete_expired': return 'canceled';
        case 'incomplete':
        case 'paused': return 'none';
    }
    return sub.membershipStatus === 'active' ? 'unknown' : sub.membershipStatus;
};

/** ¿Stripe le seguiría cobrando? */
export const canPauseBilling = (sub?: Pick<ISubscription, 'stripeSubscriptionId' | 'membershipStatus' | 'stripeStatus'> | null): boolean =>
    Boolean(sub?.stripeSubscriptionId) && ['paying', 'trial', 'past_due', 'unknown'].includes(subscriptionState(sub));
