/**
 * Acceso al panel de la plataforma (/platform-admin/*).
 *
 * No confundir con el área de administración de cada negocio (adminPin): aquí
 * solo entra la cuenta de Google cuyo uid está en PLATFORM_ADMIN_UIDS.
 */
import { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { verifyPlatformAdminToken } from '../services/firebase.service';
import { asyncHandler } from './asyncHandler.middleware';

const MAX_SESSION_SECONDS = 12 * 60 * 60;

/** Se lee en cada petición. Variable vacía o ausente = nadie entra. */
const adminUids = (): string[] =>
    (process.env.PLATFORM_ADMIN_UIDS ?? '').split(',').map((uid) => uid.trim()).filter(Boolean);

const unauthorized = (res: Response) =>
    res.status(401).json({ code: 'SIGN_IN_REQUIRED', message: 'Inicia sesión de nuevo' });

export const requirePlatformAdmin = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return unauthorized(res);

    let token;
    try {
        token = await verifyPlatformAdminToken(header.slice(7));
    } catch {
        return unauthorized(res);
    }

    if (!adminUids().includes(token.uid) || !token.emailVerified || token.signInProvider !== 'google.com') {
        // El uid basta para investigar; el correo no se registra
        console.warn('[PlatformAdmin] Acceso rechazado, uid:', token.uid);
        return res.status(403).json({ code: 'NOT_PLATFORM_ADMIN', message: 'Esta cuenta no tiene acceso' });
    }

    if (Date.now() / 1000 - token.authTime >= MAX_SESSION_SECONDS) return unauthorized(res);

    req.platformAdmin = { uid: token.uid };
    return next();
});

/** Va antes de requirePlatformAdmin, para limitar también los intentos fallidos. */
export const createPlatformAdminLimiter = (limit = 300) => rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { code: 'TOO_MANY_REQUESTS', message: 'Demasiadas solicitudes. Espera unos minutos.' },
});
