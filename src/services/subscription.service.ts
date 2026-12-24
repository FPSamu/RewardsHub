import { SubscriptionModel, PlanType, MembershipStatus } from '../models/subscription.model';
import * as stripeService from './stripe.service';

/**
 * Create a subscription record for a new business
 */
export const createSubscription = async (
    businessId: string, 
    email: string, 
    name: string
) => {
    // Create customer in Stripe
    const stripeCustomerId = await stripeService.createCustomer(businessId, email, name);

    // Create subscription record in MongoDB
    const subscription = await SubscriptionModel.create({
        businessId,
        stripeCustomerId,
        planType: 'monthly', // Default plan
        membershipStatus: 'none'
    });

    return subscription;
};

/**
 * Get subscription by business ID
 */
export const getSubscriptionByBusinessId = async (businessId: string) => {
    return await SubscriptionModel.findOne({ businessId });
};

/**
 * Get subscription by Stripe customer ID
 */
export const getSubscriptionByStripeCustomerId = async (stripeCustomerId: string) => {
    return await SubscriptionModel.findOne({ stripeCustomerId });
};

/**
 * Get subscription by Stripe subscription ID
 */
export const getSubscriptionByStripeSubscriptionId = async (stripeSubscriptionId: string) => {
    return await SubscriptionModel.findOne({ stripeSubscriptionId });
};

/** Datos que solo Stripe conoce; membershipStatus no distingue una prueba de un pago. */
export interface StripeDetails {
    stripeStatus: string;
    trialEnd: Date | null;
}

/**
 * Update subscription status
 */
export const updateSubscriptionStatus = async (
    stripeSubscriptionId: string,
    status: MembershipStatus,
    currentPeriodStart?: Date,
    currentPeriodEnd?: Date,
    cancelAtPeriodEnd?: boolean,
    stripeDetails?: StripeDetails
) => {
    const update: any = {
        membershipStatus: status,
        ...stripeDetails,
    };

    if (currentPeriodStart) update.currentPeriodStart = currentPeriodStart;
    if (currentPeriodEnd) update.currentPeriodEnd = currentPeriodEnd;
    if (cancelAtPeriodEnd !== undefined) update.cancelAtPeriodEnd = cancelAtPeriodEnd;

    return await SubscriptionModel.findOneAndUpdate(
        { stripeSubscriptionId },
        update,
        { new: true }
    );
};

/**
 * Activate subscription (after successful payment)
 */
export const activateSubscription = async (
    businessId: string,
    planType: PlanType,
    stripeSubscriptionId?: string,
    currentPeriodStart?: Date,
    currentPeriodEnd?: Date,
    stripeDetails?: StripeDetails
) => {
    const update: any = {
        planType,
        membershipStatus: planType === 'lifetime_access' ? 'lifetime' : 'active',
        ...stripeDetails,
    };

    if (stripeSubscriptionId) {
        update.stripeSubscriptionId = stripeSubscriptionId;
    }

    if (currentPeriodStart) {
        update.currentPeriodStart = currentPeriodStart;
    }

    if (currentPeriodEnd) {
        update.currentPeriodEnd = currentPeriodEnd;
    }

    // La pausa era de la suscripción anterior, la nueva sí cobra
    if (stripeSubscriptionId) {
        await SubscriptionModel.updateOne(
            { businessId, stripeSubscriptionId: { $ne: stripeSubscriptionId } },
            { $unset: { billingPause: 1 } }
        );
    }

    const subscription = await SubscriptionModel.findOneAndUpdate(
        { businessId },
        update,
        { new: true }
    );

    // Update business status to active when subscription is activated
    const { updateBusiness } = await import('./business.service');
    try {
        await updateBusiness(businessId, { status: 'active' });
        console.log(`✅ Business ${businessId} status updated to active`);
    } catch (err) {
        console.error(`⚠️ Failed to update business status for ${businessId}:`, err);
    }

    return subscription;
};

/**
 * Check if business has an active subscription
 */
export const hasActiveSubscription = async (businessId: string): Promise<boolean> => {
    const subscription = await SubscriptionModel.findOne({ businessId });
    
    if (!subscription) return false;

    // Lifetime access is always active
    if (subscription.membershipStatus === 'lifetime') return true;
    
    // Check active status with valid period
    if (subscription.membershipStatus === 'active') {
        if (subscription.currentPeriodEnd && subscription.currentPeriodEnd > new Date()) {
            return true;
        }
    }

    return false;
};

/**
 * Cancel subscription at period end
 */
export const cancelSubscriptionAtPeriodEnd = async (businessId: string) => {
    const subscription = await SubscriptionModel.findOne({ businessId });
    
    if (!subscription || !subscription.stripeSubscriptionId) {
        throw new Error('No active subscription found');
    }

    // Update in Stripe
    await stripeService.cancelSubscription(subscription.stripeSubscriptionId);

    // Update in database
    return await SubscriptionModel.findOneAndUpdate(
        { businessId },
        { cancelAtPeriodEnd: true },
        { new: true }
    );
};

/**
 * Update subscription plan
 */
export const updateSubscriptionPlan = async (
    businessId: string,
    newPlanType: 'monthly' | 'yearly'
) => {
    const subscription = await SubscriptionModel.findOne({ businessId });
    
    if (!subscription || !subscription.stripeSubscriptionId) {
        throw new Error('No active subscription found');
    }

    // Update in Stripe
    await stripeService.updateSubscriptionPlan(subscription.stripeSubscriptionId, newPlanType);

    // Update in database
    return await SubscriptionModel.findOneAndUpdate(
        { businessId },
        { planType: newPlanType },
        { new: true }
    );
};
