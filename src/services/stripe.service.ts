import Stripe from 'stripe';
import { PlanType } from '../models/subscription.model';
import { TRIAL_DAYS } from '../helpers/trialPromo';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY || '', {
    apiVersion: '2026-02-25.clover'
});

// Plan price IDs from Stripe Dashboard
const PLAN_PRICES = {
    monthly: process.env.STRIPE_MONTHLY_PRICE_ID || '',
    yearly: process.env.STRIPE_YEARLY_PRICE_ID || '',
    lifetime_access: process.env.STRIPE_LIFETIME_PRICE_ID || ''
};

/**
 * Create a Stripe customer
 */
export const createCustomer = async (businessId: string, email: string, name: string) => {
    const customer = await stripe.customers.create({
        email,
        name,
        metadata: { businessId }
    });

    return customer.id;
};

/**
 * Create a checkout session for subscription or one-time payment
 */
export const createCheckoutSession = async (
    stripeCustomerId: string,
    businessId: string,
    planType: PlanType,
    successUrl: string,
    cancelUrl: string,
    trialDays: number = TRIAL_DAYS
) => {
    const priceId = PLAN_PRICES[planType];
    
    if (!priceId) {
        throw new Error(`Price ID not configured for plan: ${planType}`);
    }

    const isSubscription = planType !== 'lifetime_access';

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
        customer: stripeCustomerId,
        payment_method_types: ['card'],
        line_items: [
            {
                price: priceId,
                quantity: 1,
            },
        ],
        mode: isSubscription ? 'subscription' : 'payment',
        // Con la prueba ya alargada no se suma además un descuento de Stripe
        allow_promotion_codes: trialDays === TRIAL_DAYS,
        success_url: successUrl,
        cancel_url: cancelUrl,
        metadata: {
            businessId,
            planType
        },
        // Free trial — card is required at checkout but never charged
        // until the trial ends; Stripe handles the auto-charge on its own.
        ...(isSubscription && {
            subscription_data: {
                trial_period_days: trialDays,
            },
        }),
    };

    const session = await stripe.checkout.sessions.create(sessionParams);
    return session;
};

/**
 * Cancel a subscription at period end
 */
export const cancelSubscription = async (subscriptionId: string) => {
    return await stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true
    });
};

/**
 * Immediately cancel a subscription
 */
export const cancelSubscriptionImmediately = async (subscriptionId: string) => {
    return await stripe.subscriptions.cancel(subscriptionId);
};

/**
 * Update subscription to a different plan
 */
export const updateSubscriptionPlan = async (
    subscriptionId: string, 
    newPlanType: 'monthly' | 'yearly'
) => {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    
    return await stripe.subscriptions.update(subscriptionId, {
        items: [{
            id: subscription.items.data[0].id,
            price: PLAN_PRICES[newPlanType],
        }],
        proration_behavior: 'create_prorations'
    });
};

/** El panel espera la respuesta: mejor un aviso pronto que los 80 s que Stripe da por defecto. */
const PANEL_REQUEST = { timeout: 10_000, maxNetworkRetries: 1 };

/** Deja de cobrar: las facturas nuevas se anulan solas. No toca las que ya estaban abiertas. */
export const pauseCollection = (subscriptionId: string) =>
    stripe.subscriptions.update(subscriptionId, { pause_collection: { behavior: 'void' } }, PANEL_REQUEST);

export const resumeCollection = (subscriptionId: string) =>
    stripe.subscriptions.update(subscriptionId, { pause_collection: '' }, PANEL_REQUEST);

export const listOpenInvoices = (stripeCustomerId: string) =>
    stripe.invoices.list({ customer: stripeCustomerId, status: 'open', limit: 20 }, PANEL_REQUEST);

export const dashboardUrl = (path: string): string => {
    const mode = process.env.STRIPE_SECRET_KEY?.includes('_test_') ? 'test/' : '';
    return `https://dashboard.stripe.com/${mode}${path}`;
};

/**
 * Retrieve subscription details from Stripe
 */
export const getSubscription = async (subscriptionId: string) => {
    return await stripe.subscriptions.retrieve(subscriptionId);
};

/**
 * Create a billing portal session
 */
export const createBillingPortalSession = async (
    stripeCustomerId: string,
    returnUrl: string
) => {
    const session = await stripe.billingPortal.sessions.create({
        customer: stripeCustomerId,
        return_url: returnUrl,
    });

    return session;
};

export { stripe };
