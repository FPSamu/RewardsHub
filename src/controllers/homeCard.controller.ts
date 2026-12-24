import { Request, Response } from 'express';
import multer from 'multer';
import { PanelInputError } from '../helpers/panelInput';
import { FLAG_PLATFORMS } from '../models/featureFlag.model';
import * as cards from '../services/homeCard.service';
import { badRequest, isId } from './platformMetrics.controller';

/**
 * GET /home-card?platform=ios — { card } vigente o { card: null }.
 * Público: es lo mismo para todos los clientes.
 */
export const getHomeCard = async (req: Request, res: Response) => {
    const platform = FLAG_PLATFORMS.find((p) => p === req.query.platform);
    if (!platform) return res.status(400).json({ message: 'platform must be ios or android' });
    res.set('Cache-Control', 'no-store');
    return res.json({ card: await cards.getVisibleCard(platform) });
};

// ─── Panel ────────────────────────────────────────────────────────────────────

/** Traduce los errores esperados; el resto llega a asyncHandler como 500. */
const respond = async (res: Response, run: () => Promise<Response>) => {
    try {
        return await run();
    } catch (err) {
        if (err instanceof PanelInputError) return badRequest(res, err.message);
        if (err instanceof cards.CardError) return res.status(err.status).json({ message: err.message });
        throw err;
    }
};

const save = (req: Request, res: Response, id: string | null) => respond(res, async () => {
    const { body } = req;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest(res, 'Faltan datos');
    const card = await cards.saveCard(id, body, { adminUid: req.platformAdmin!.uid, ip: req.ip });
    return res.status(id ? 200 : 201).json({ card });
});

export const listCards = async (_req: Request, res: Response) => res.json({ cards: await cards.listCards() });
export const createCard = (req: Request, res: Response) => save(req, res, null);
export const updateCard = async (req: Request, res: Response) =>
    (isId(req.params.id) ? save(req, res, req.params.id) : res.status(404).json({ message: 'No existe esa tarjeta' }));

const MAX_IMAGE_MB = 5;
const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_MB * 1024 * 1024, files: 1 } }).single('image');

export const uploadImage = (req: Request, res: Response) => respond(res, async () => {
    const error = await new Promise<unknown>((resolve) => { receive(req, res, resolve); });
    if (error) {
        return badRequest(res, (error as multer.MulterError).code === 'LIMIT_FILE_SIZE'
            ? `La imagen pesa más de ${MAX_IMAGE_MB} MB` : 'No se pudo recibir la imagen');
    }
    if (!req.file) return badRequest(res, 'Elige una imagen');
    return res.status(201).json({ imageUrl: await cards.uploadCardImage(req.file) });
});
