import crypto from 'crypto';

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest();

/**
 * Compara en tiempo constante un valor recibido con el secreto configurado.
 * Sin secreto configurado nunca coincide. Se comparan los SHA-256 porque
 * timingSafeEqual exige la misma longitud.
 */
export const secretMatches = (received: unknown, expected: string | undefined): boolean => {
    if (!expected || typeof received !== 'string') return false;
    return crypto.timingSafeEqual(sha256(received), sha256(expected));
};
