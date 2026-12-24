import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Express 4 no captura los errores de handlers async: una promesa rechazada
 * tumba el proceso. Este envoltorio la convierte en un 500.
 */
export const asyncHandler =
    (handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
    (req, res, next) => {
        handler(req, res, next).catch((err) => {
            console.error(`❌ [${req.method} ${req.baseUrl}${req.path}]`, err);
            if (res.headersSent) return next(err);
            return res.status(500).json({ message: 'internal server error' });
        });
    };
