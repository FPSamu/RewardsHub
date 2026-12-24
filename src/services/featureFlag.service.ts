/**
 * Feature flags
 *
 * - evaluateFlag: función pura que decide si una función está encendida. La usan
 *   por igual GET /flags y las comprobaciones del propio servidor.
 * - getFlags: definiciones en memoria 30 s. Si la base de datos falla se usa la
 *   última copia y, si no hay, los valores de fábrica (config/featureFlags.ts).
 */
import crypto from 'crypto';
import mongoose from 'mongoose';
import { DEFAULT_FLAGS } from '../config/featureFlags';
import { FeatureFlagModel, FlagApp, FlagDefinition, FlagPlatform } from '../models/featureFlag.model';
import { PlatformAuditLogModel } from '../models/platformAuditLog.model';

export interface FlagContext {
    app: FlagApp;
    platform?: FlagPlatform;
    version?: string;
    userId?: string;
    businessId?: string;
}

// ─── Evaluación ───────────────────────────────────────────────────────────────

const VERSION = /^\d+(\.\d+){0,3}$/;

/** ¿`version` es igual o posterior a `minimum`? Una versión ilegible cuenta como anterior. */
const isAtLeast = (version: string | undefined, minimum: string): boolean => {
    // "1.2.3+6" → "1.2.3": el número de build no cuenta
    const core = version?.trim().split('+')[0] ?? '';
    if (!VERSION.test(core)) return false;
    const a = core.split('.').map(Number);
    const b = minimum.split('.').map(Number);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const diff = (a[i] ?? 0) - (b[i] ?? 0);
        if (diff !== 0) return diff > 0;
    }
    return true;
};

/** Posición estable de una cuenta en [0, 100) para una función: siempre da lo mismo. */
export const rolloutPosition = (key: string, accountId: string): number =>
    (crypto.createHash('sha256').update(`${key}:${accountId}`).digest().readUInt32BE(0) / 2 ** 32) * 100;

export const evaluateFlag = (flag: FlagDefinition, context: FlagContext): boolean => {
    if (!flag.enabled || !flag.apps.includes(context.app)) return false;

    // La web y el servidor siempre corren la última versión: no tienen
    // plataforma ni versión mínima.
    if (context.app === 'client_app' || context.app === 'business_app') {
        if (!context.platform || !flag.platforms.includes(context.platform)) return false;
        if (flag.minVersion && !isAtLeast(context.version, flag.minVersion)) return false;
    }

    const { userId, businessId } = context;
    switch (flag.audience) {
        case 'everyone':
            return true;
        case 'selected':
            return Boolean(
                (userId && flag.userIds.includes(userId)) ||
                (businessId && flag.businessIds.includes(businessId))
            );
        case 'percentage': {
            const accountId = userId ?? businessId;
            return Boolean(accountId) && rolloutPosition(flag.key, accountId as string) < flag.percentage;
        }
        default:
            return false;
    }
};

// ─── Definiciones en memoria ──────────────────────────────────────────────────

const CACHE_MS = 30_000;
/** Tras un fallo se reintenta antes, pero no en cada petición. */
const RETRY_MS = 5_000;
const QUERY_TIMEOUT_MS = 3_000;

let cache: { flags: FlagDefinition[]; expiresAt: number } | null = null;
let loading: Promise<FlagDefinition[]> | null = null;
/** Cambia con cada invalidación: una lectura que empezó antes no pisa la caché. */
let generation = 0;

export const invalidateFlagCache = (): void => {
    generation++;
    loading = null;
    if (cache) cache.expiresAt = 0;
};

/** Solo para tests: olvida también la última copia. */
export const resetFlagCache = (): void => {
    invalidateFlagCache();
    cache = null;
};

const toDefinition = (doc: any): FlagDefinition => ({
    key: doc.key,
    description: doc.description,
    enabled: doc.enabled,
    apps: [...doc.apps],
    platforms: [...doc.platforms],
    minVersion: doc.minVersion ?? null,
    audience: doc.audience,
    userIds: doc.userIds.map(String),
    businessIds: doc.businessIds.map(String),
    percentage: doc.percentage,
    reviewBy: doc.reviewBy ?? null,
});

/** Las de fábrica más lo guardado, que manda. */
const readFlags = async (): Promise<FlagDefinition[]> => {
    // Sin conexión, Mongoose dejaría la consulta en espera 10 s
    if (mongoose.connection.readyState !== 1) throw new Error('database not connected');
    const docs = await FeatureFlagModel.find().maxTimeMS(QUERY_TIMEOUT_MS).lean();
    const byKey = new Map(DEFAULT_FLAGS.map((f) => [f.key, f]));
    docs.forEach((d) => byKey.set(d.key, toDefinition(d)));
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
};

const loadFlags = async (): Promise<FlagDefinition[]> => {
    const startedAt = generation;
    let flags: FlagDefinition[];
    let ttl = CACHE_MS;
    try {
        flags = await readFlags();
    } catch (err: any) {
        console.error('[Flags] No se pudieron leer, uso la última copia:', err?.message);
        flags = cache?.flags ?? [...DEFAULT_FLAGS];
        ttl = RETRY_MS;
    }
    if (startedAt === generation) {
        cache = { flags, expiresAt: Date.now() + ttl };
        loading = null;
    }
    return flags;
};

export const getFlags = async (): Promise<FlagDefinition[]> => {
    if (cache && cache.expiresAt > Date.now()) return cache.flags;
    loading ??= loadFlags();
    return loading;
};

/** Resultado de cada función de esa app. Solo llaves y booleanos. */
export const evaluateFlagsFor = async (context: FlagContext): Promise<Record<string, boolean>> => {
    const flags = await getFlags();
    return Object.fromEntries(
        flags.filter((f) => f.apps.includes(context.app)).map((f) => [f.key, evaluateFlag(f, context)])
    );
};

/**
 * Comprobación del propio servidor. Todo endpoint de una función con flag debe
 * llamarla: esconder el botón en la app no apaga la función.
 */
export const isFlagEnabled = async (key: string, account: { userId?: string; businessId?: string } = {}): Promise<boolean> => {
    const flag = (await getFlags()).find((f) => f.key === key);
    return flag ? evaluateFlag(flag, { app: 'server', ...account }) : false;
};

// ─── Administración ───────────────────────────────────────────────────────────

export interface AuditActor {
    adminUid: string;
    ip?: string;
    reason?: string;
}

export class FlagError extends Error {
    constructor(public status: 404 | 409, message: string) {
        super(message);
    }
}

/** Lista para el panel: directo de la base de datos, sin caché. */
export const listFlags = readFlags;

/** Guarda el cambio y su registro en una transacción: nunca queda uno sin el otro. */
const saveWithAudit = async (
    action: 'flag.create' | 'flag.update',
    key: string,
    actor: AuditActor,
    buildNext: (current: FlagDefinition | null) => FlagDefinition
): Promise<FlagDefinition> => {
    const saved = await mongoose.connection.transaction(async (session) => {
        const doc = await FeatureFlagModel.findOne({ key }).session(session).lean();
        const before = doc ? toDefinition(doc) : DEFAULT_FLAGS.find((f) => f.key === key) ?? null;
        const after = buildNext(before);
        await FeatureFlagModel.updateOne({ key }, { $set: after }, { upsert: true, runValidators: true, session });
        await PlatformAuditLogModel.create(
            [{ ...actor, action, targetType: 'featureFlag', targetId: key, before, after }],
            { session }
        );
        return after;
    });
    invalidateFlagCache();
    return saved as unknown as FlagDefinition;
};

export const createFlag = (flag: FlagDefinition, actor: AuditActor): Promise<FlagDefinition> =>
    saveWithAudit('flag.create', flag.key, actor, (current) => {
        if (current) throw new FlagError(409, 'Ya existe una función con esa clave');
        return flag;
    });

export const updateFlag = (
    key: string,
    changes: Partial<Omit<FlagDefinition, 'key'>>,
    actor: AuditActor
): Promise<FlagDefinition> =>
    saveWithAudit('flag.update', key, actor, (current) => {
        if (!current) throw new FlagError(404, 'No existe una función con esa clave');
        return { ...current, ...changes };
    });
