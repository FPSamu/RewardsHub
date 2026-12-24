/**
 * Tarjeta del inicio de la app de clientes.
 *
 * Hay un solo espacio: dos tarjetas publicadas no pueden coincidir en fechas y
 * plataforma.
 */
import crypto from 'crypto';
import mongoose, { ClientSession } from 'mongoose';
import sharp from 'sharp';
import { parseCard } from '../helpers/cardInput';
import { addDays, mexicoDay, startOfMexicoDay } from '../helpers/mexicoTime';
import { fail, PanelInputError } from '../helpers/panelInput';
import { createTtlCache } from '../helpers/ttlCache';
import { FlagPlatform } from '../models/featureFlag.model';
import { CardContent, HomeCardModel } from '../models/homeCard.model';
import { PlatformAuditLogModel } from '../models/platformAuditLog.model';
import { AuditActor } from './featureFlag.service';
import { uploadFile } from './upload.service';

export class CardError extends Error {
    constructor(public status: 404 | 409, message: string) {
        super(message);
    }
}

type SavedCard = CardContent & { id: string };

const toContent = (doc: CardContent): CardContent => ({
    title: doc.title,
    text: doc.text ?? null,
    imageUrl: doc.imageUrl ?? null,
    buttonLabel: doc.buttonLabel ?? null,
    buttonUrl: doc.buttonUrl ?? null,
    platforms: [...doc.platforms],
    startDay: doc.startDay,
    endDay: doc.endDay,
    isActive: doc.isActive,
});

// ─── App de clientes ──────────────────────────────────────────────────────────

/** Se guardan las publicadas, no la vigente: así cambia a medianoche aunque siga en memoria. */
const cache = createTtlCache<SavedCard[]>(30_000);
export const resetCardCache = cache.clear;

const readActive = async (): Promise<SavedCard[]> => {
    const docs = await HomeCardModel.find({ isActive: true, endDay: { $gte: mexicoDay(new Date()) } })
        .sort({ startDay: -1, _id: -1 }).maxTimeMS(3_000).lean();
    return docs.map((d) => ({ id: String(d._id), ...toContent(d) }));
};

export const getVisibleCard = async (platform: FlagPlatform, now = new Date()) => {
    const today = mexicoDay(now);
    const card = (await cache.get('active', readActive))
        .find((c) => c.platforms.includes(platform) && c.startDay <= today && c.endDay >= today);
    if (!card) return null;
    return {
        id: card.id,
        title: card.title,
        text: card.text,
        imageUrl: card.imageUrl,
        button: card.buttonLabel && card.buttonUrl ? { label: card.buttonLabel, url: card.buttonUrl } : null,
        // Para que la app la quite a tiempo aunque no vuelva a preguntar
        endsAt: startOfMexicoDay(addDays(card.endDay, 1)),
    };
};

// ─── Panel ────────────────────────────────────────────────────────────────────

export type CardState = 'off' | 'scheduled' | 'visible' | 'finished';

const stateOf = (card: CardContent, today: string): CardState => {
    if (card.endDay < today) return 'finished';
    if (!card.isActive) return 'off';
    return card.startDay > today ? 'scheduled' : 'visible';
};

const toPanel = (card: SavedCard) => ({ ...card, state: stateOf(card, mexicoDay(new Date())) });

const MAX_LISTED = 50;

export const listCards = async () => {
    const docs = await HomeCardModel.find().sort({ endDay: -1, _id: -1 }).limit(MAX_LISTED).lean();
    return docs.map((d) => toPanel({ id: String(d._id), ...toContent(d) }));
};

const assertFree = async (id: string, card: CardContent, session: ClientSession) => {
    if (!card.isActive) return;
    const other = await HomeCardModel.findOne({
        _id: { $ne: id }, isActive: true, platforms: { $in: card.platforms },
        startDay: { $lte: card.endDay }, endDay: { $gte: card.startDay },
    }, { title: 1 }).session(session).lean();
    if (other) throw new CardError(409, `Ya hay una tarjeta publicada en esas fechas: "${other.title}". Quítala o cambia las fechas.`);
};

/** Sin `id` crea. El cambio y su registro van en una transacción. */
export const saveCard = async (id: string | null, changes: Record<string, unknown>, actor: AuditActor) => {
    const _id = id ?? new mongoose.Types.ObjectId().toString();
    let saved!: CardContent;
    await mongoose.connection.transaction(async (session) => {
        const doc = id ? await HomeCardModel.findById(id).session(session).lean() : null;
        if (id && !doc) throw new CardError(404, 'No existe esa tarjeta');
        const before = doc && toContent(doc);
        saved = parseCard({ ...before, ...changes }, mexicoDay(new Date()));
        await assertFree(_id, saved, session);
        await HomeCardModel.updateOne({ _id }, { $set: saved }, { upsert: !id, session });
        await PlatformAuditLogModel.create([{
            ...actor, action: id ? 'card.update' : 'card.create', targetType: 'homeCard', targetId: _id, before, after: saved,
        }], { session });
    });
    cache.clear();
    return toPanel({ id: _id, ...saved });
};

const IMAGE_FORMATS = ['jpeg', 'png', 'webp'];

/**
 * Recorta la imagen al tamaño de la tarjeta y la sube. Volver a generarla también
 * quita los datos ocultos de la foto, como la ubicación.
 */
export const uploadCardImage = async (file: Express.Multer.File): Promise<string> => {
    let buffer: Buffer;
    try {
        const image = sharp(file.buffer);
        const { format } = await image.metadata();
        if (!format || !IMAGE_FORMATS.includes(format)) return fail('La imagen debe ser JPG, PNG o WebP');
        buffer = await image.rotate().resize({ width: 1200, height: 600, fit: 'cover' })
            .flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
    } catch (err) {
        if (err instanceof PanelInputError) throw err;
        return fail('No se pudo leer la imagen. Prueba con otra');
    }
    // Dentro de logos/, que ya es una carpeta pública del bucket
    return uploadFile({ ...file, buffer, mimetype: 'image/jpeg', originalname: `${crypto.randomUUID()}.jpg` }, 'logos/home-cards');
};
