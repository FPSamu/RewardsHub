import { RequestHandler } from 'express';
import { secretMatches } from '../helpers/secrets';

/**
 * Endpoints internos: exige el header x-admin-secret igual a ADMIN_SECRET.
 * Si la variable no está configurada, rechaza todo.
 */
export const requireAdminSecret: RequestHandler = (req, res, next) => {
    if (!secretMatches(req.headers['x-admin-secret'], process.env.ADMIN_SECRET)) {
        return res.status(403).json({ message: 'Forbidden' });
    }
    return next();
};
