import { Request, Response } from 'express';
import { verifyAccessToken } from '../services/auth.service';
import { evaluateFlagsFor, FlagContext } from '../services/featureFlag.service';
import { FLAG_PLATFORMS } from '../models/featureFlag.model';

// `server` no se expone: esas funciones solo las consulta el propio backend
const PUBLIC_APPS = ['client_app', 'business_app', 'web'] as const;

/**
 * GET /flags?app=client_app&platform=ios&version=1.2.3
 *
 * Público, con sesión opcional. Devuelve solo { flags: { clave: booleano } }.
 *
 * Una sesión vencida responde 401 en lugar de contestar como si no hubiera
 * sesión: así el cliente la renueva y reintenta, y no guarda como apagada una
 * función que esa cuenta sí tiene.
 */
export const getFlags = async (req: Request, res: Response) => {
    const app = PUBLIC_APPS.find((a) => a === req.query.app);
    if (!app) return res.status(400).json({ message: 'app must be client_app, business_app or web' });

    const context: FlagContext = {
        app,
        platform: FLAG_PLATFORMS.find((p) => p === req.query.platform),
        version: typeof req.query.version === 'string' ? req.query.version : undefined,
    };

    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
        try {
            const { sub, role } = verifyAccessToken(auth.slice(7));
            if (role === 'user') context.userId = sub;
            if (role === 'business') context.businessId = sub;
        } catch {
            return res.status(401).json({ message: 'invalid token' });
        }
    }

    res.set('Cache-Control', 'private, no-store');
    return res.json({ flags: await evaluateFlagsFor(context) });
};
