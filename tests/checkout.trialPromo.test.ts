/**
 * Código de promoción del checkout: 60 días de prueba en vez de 30, solo en la
 * primera suscripción. No usa base de datos y Stripe está simulado.
 */
import express from 'express';
import request from 'supertest';

const mockCreateSession = jest.fn();
jest.mock('stripe', () => jest.fn().mockImplementation(() => ({
    checkout: { sessions: { create: mockCreateSession } },
})));
jest.mock('../src/services/subscription.service');

process.env.STRIPE_MONTHLY_PRICE_ID = 'price_mensual';
process.env.STRIPE_YEARLY_PRICE_ID = 'price_anual';
process.env.STRIPE_LIFETIME_PRICE_ID = 'price_vida';

// Con require y no import: stripe.service lee los precios al cargarse
const { createCheckoutSession } = require('../src/controllers/subscription.controller');
const subscriptionService = jest.mocked(
    require('../src/services/subscription.service') as typeof import('../src/services/subscription.service')
);

const app = express();
app.use(express.json());
app.post('/checkout', (req, _res, next) => {
    (req as any).business = { id: 'biz_1', email: 'cafe@test.com', username: 'Café' };
    next();
}, createCheckoutSession);

beforeEach(() => {
    process.env.TRIAL_PROMO_CODES = 'AMIGO2, Cafe60';
    delete process.env.LIFETIME_ACCESS_CODE;
    mockCreateSession.mockReset().mockResolvedValue({ id: 'cs_1', url: 'https://stripe.test/pagar' });
    subscriptionService.createSubscription.mockReset().mockResolvedValue({ stripeCustomerId: 'cus_nuevo' } as any);
});

afterEach(() => { delete process.env.TRIAL_PROMO_CODES; });

const checkout = (body: object, subscription?: object) => {
    subscriptionService.getSubscriptionByBusinessId.mockReset()
        .mockResolvedValue((subscription ? { stripeCustomerId: 'cus_1', ...subscription } : null) as any);
    return request(app).post('/checkout').send(body);
};

const sentToStripe = () => mockCreateSession.mock.calls[0][0];

describe('checkout con código de promoción', () => {
    it.each([undefined, ''])('sin código (%p) la prueba sigue siendo de 30 días', async (promoCode) => {
        const res = await checkout({ plan: 'monthly', promoCode });
        expect(res.status).toBe(200);
        expect(sentToStripe()).toMatchObject({ subscription_data: { trial_period_days: 30 }, allow_promotion_codes: true });
    });

    it.each([
        ['monthly', 'price_mensual', 'AMIGO2'],
        ['yearly', 'price_anual', ' cafe60 '],
    ])('plan %s: 60 días y ningún descuento de Stripe encima', async (plan, price, promoCode) => {
        const res = await checkout({ plan, promoCode }, {});
        expect(res.status).toBe(200);
        expect(res.body.url).toBe('https://stripe.test/pagar');
        expect(sentToStripe()).toMatchObject({
            line_items: [{ price, quantity: 1 }],
            subscription_data: { trial_period_days: 60 },
            allow_promotion_codes: false,
        });
    });

    it.each(['OTRO', 'AMIGO2, Cafe60', ',', ' ', { $ne: '' }])('rechaza %p sin tocar Stripe', async (promoCode) => {
        const res = await checkout({ plan: 'monthly', promoCode });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/no es válido/);
        expect(subscriptionService.createSubscription).not.toHaveBeenCalled();
        expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it.each([undefined, '', ' , '])('con TRIAL_PROMO_CODES=%p ningún código sirve', async (codes) => {
        if (codes === undefined) delete process.env.TRIAL_PROMO_CODES;
        else process.env.TRIAL_PROMO_CODES = codes;
        expect((await checkout({ plan: 'monthly', promoCode: 'AMIGO2' })).status).toBe(400);
        expect((await checkout({ plan: 'monthly', promoCode: ' ' })).status).toBe(400);
    });

    it('no sirve si el negocio ya tuvo una suscripción, aunque la haya cancelado', async () => {
        const before = { stripeSubscriptionId: 'sub_vieja', membershipStatus: 'canceled' };
        const res = await checkout({ plan: 'monthly', promoCode: 'AMIGO2' }, before);
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/primera suscripción/);
        expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('el plan de por vida con su propio código sigue igual y no lleva prueba', async () => {
        process.env.LIFETIME_ACCESS_CODE = 'de-por-vida';
        const res = await checkout({ plan: 'lifetime_access', code: 'de-por-vida' });
        expect(res.status).toBe(200);
        expect(sentToStripe()).toMatchObject({ mode: 'payment', allow_promotion_codes: true });
        expect(sentToStripe()).not.toHaveProperty('subscription_data');
    });

    it('no abre el plan de por vida', async () => {
        const res = await checkout({ plan: 'lifetime_access', promoCode: 'AMIGO2' });
        expect(res.status).toBe(400);
        expect(mockCreateSession).not.toHaveBeenCalled();
    });
});
