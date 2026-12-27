import { secretMatches } from './secrets';

/** Prueba gratis de cualquier suscripción nueva. */
export const TRIAL_DAYS = 30;
/** Prueba gratis con un código de TRIAL_PROMO_CODES. */
export const PROMO_TRIAL_DAYS = 60;

const normalize = (code: string) => code.trim().toUpperCase();

/**
 * TRIAL_PROMO_CODES lleva los códigos separados por comas, sin importar
 * mayúsculas. Sin configurar, ningún código es válido.
 */
export const isTrialPromoCode = (code: unknown): boolean => {
    if (typeof code !== 'string') return false;
    const received = normalize(code);
    return (process.env.TRIAL_PROMO_CODES ?? '')
        .split(',')
        .map(normalize)
        .some((valid) => secretMatches(received, valid));
};
