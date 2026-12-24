import { Request, Response, NextFunction } from 'express';
import { RequestHandler } from 'express';
import { rejectBlockedAccount } from '../helpers/accountBlock';
import { verifyAccessToken } from '../services/auth.service';
import * as userService from '../services/user.service';
import * as businessService from '../services/business.service';

/**
 * Generic middleware: verifies the Bearer token, reads `role` from the payload,
 * and resolves the account in a single DB query.
 *
 * - role === 'business' → populates req.business (and req.user as alias)
 * - role === 'user'     → populates req.user
 * - no role (legacy token without role field) → falls back to double-lookup
 *
 * Una cuenta bloqueada recibe 401 ACCOUNT_BLOCKED desde la siguiente petición,
 * aunque su token siga vigente.
 */
export const authenticate: RequestHandler = async (req, res, next) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ message: 'missing token' });

    try {
        const payload = verifyAccessToken(auth.slice(7));
        const { sub: id, role } = payload;

        if (role === 'business') {
            const found = await businessService.findBusinessWithBlock(id);
            if (!found) return res.status(401).json({ message: 'invalid token' });
            if (found.isBlocked) return rejectBlockedAccount(res, 401);
            req.business = found.business;
            (req as any).user = found.business; // backward-compat alias
            return next();
        }

        if (role === 'user') {
            const found = await userService.findUserWithBlock(id);
            if (!found) return res.status(401).json({ message: 'invalid token' });
            if (found.isBlocked) return rejectBlockedAccount(res, 401);
            req.user = found.user;
            return next();
        }

        // Legacy tokens without role: try user first, then business
        const user = await userService.findUserWithBlock(id);
        const business = user ? undefined : await businessService.findBusinessWithBlock(id);
        if (user?.isBlocked || business?.isBlocked) return rejectBlockedAccount(res, 401);
        if (user) { req.user = user.user; return next(); }
        if (business) { req.business = business.business; (req as any).user = business.business; return next(); }

        return res.status(401).json({ message: 'invalid token' });
    } catch {
        return res.status(401).json({ message: 'invalid token' });
    }
};

/**
 * Requires that the token belongs to a business account.
 * Must run after (or replace) `authenticate` on business-only routes.
 */
export const requireBusiness: RequestHandler = async (req, res, next) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ message: 'missing token' });

    try {
        const payload = verifyAccessToken(auth.slice(7));
        const found = await businessService.findBusinessWithBlock(payload.sub);
        if (!found) return res.status(401).json({ message: 'invalid token' });
        if (found.isBlocked) return rejectBlockedAccount(res, 401);
        req.business = found.business;
        return next();
    } catch {
        return res.status(401).json({ message: 'invalid token' });
    }
};

export const requireVerification = (req: Request, res: Response, next: NextFunction) => {
    const user = (req as any).user;
    if (!user) return res.status(401).json({ message: 'Authentication required' });
    if (!user.isVerified) {
        return res.status(403).json({ message: 'Email verification required', code: 'VERIFICATION_REQUIRED' });
    }
    next();
};
