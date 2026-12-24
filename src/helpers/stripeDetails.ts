import Stripe from 'stripe';
import { StripeDetails } from '../services/subscription.service';

export const stripeDetails = (sub: Pick<Stripe.Subscription, 'status' | 'trial_end'>): StripeDetails => ({
    stripeStatus: sub.status,
    trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
});
