import { Types } from 'mongoose';
import { FLAG_APPS, FLAG_AUDIENCES, FLAG_PLATFORMS, FlagDefinition } from '../models/featureFlag.model';

/** Error de validación con un mensaje que el panel puede mostrar tal cual. */
export class FlagInputError extends Error {}

const MAX_IDS = 500;

const fail = (message: string): never => {
    throw new FlagInputError(message);
};

const text = (value: unknown, name: string, max: number): string => {
    if (typeof value !== 'string' || !value.trim()) return fail(`${name} es obligatorio`);
    if (value.trim().length > max) return fail(`${name} admite hasta ${max} caracteres`);
    return value.trim();
};

const subset = <T extends string>(value: unknown, allowed: readonly T[], name: string): T[] => {
    if (!Array.isArray(value) || value.length === 0) return fail(`Elige al menos un valor en ${name}`);
    if (!value.every((v) => allowed.includes(v))) return fail(`${name} tiene un valor desconocido`);
    return allowed.filter((a) => value.includes(a));
};

const ids = (value: unknown, name: string): string[] => {
    if (!Array.isArray(value)) return fail(`${name} debe ser una lista`);
    // isValid acepta cualquier texto de 12 caracteres; aquí solo valen los 24 hexadecimales
    const bad = value.find((v) => typeof v !== 'string' || !/^[0-9a-f]{24}$/i.test(v));
    if (bad !== undefined) return fail(`${name} tiene un id que no es válido`);
    if (value.length > MAX_IDS) return fail(`${name} admite hasta ${MAX_IDS} cuentas`);
    return [...new Set(value.map((v) => new Types.ObjectId(v as string).toString()))];
};

const date = (value: unknown): string => {
    const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
    return valid ? (value as string) : fail('La fecha de revisión debe tener el formato AAAA-MM-DD');
};

const parsers: { [K in keyof FlagDefinition]: (value: unknown) => FlagDefinition[K] } = {
    key: (v) => typeof v === 'string' && /^[a-z][a-z0-9_]{2,49}$/.test(v)
        ? v
        : fail('La clave lleva de 3 a 50 minúsculas, números o guiones bajos, y empieza con letra'),
    description: (v) => text(v, 'La descripción', 300),
    enabled: (v) => (typeof v === 'boolean' ? v : fail('enabled debe ser verdadero o falso')),
    apps: (v) => subset(v, FLAG_APPS, 'dónde aplica'),
    platforms: (v) => subset(v, FLAG_PLATFORMS, 'plataformas'),
    minVersion: (v) => {
        if (v === null || v === '') return null;
        return typeof v === 'string' && /^\d{1,4}(\.\d{1,4}){0,2}$/.test(v)
            ? v
            : fail('La versión mínima debe verse así: 1.2.3');
    },
    audience: (v) => FLAG_AUDIENCES.find((a) => a === v) ?? fail('El público no es válido'),
    userIds: (v) => ids(v, 'La lista de clientes'),
    businessIds: (v) => ids(v, 'La lista de negocios'),
    percentage: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100
        ? (v as number)
        : fail('El porcentaje debe ser un entero de 0 a 100'),
    reviewBy: (v) => (v === null || v === '' ? null : date(v)),
};

const parse = (body: Record<string, unknown>): Partial<FlagDefinition> => {
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(body)) {
        if (!Object.prototype.hasOwnProperty.call(parsers, field)) fail(`Campo desconocido: ${field.slice(0, 50)}`);
        out[field] = parsers[field as keyof FlagDefinition](value);
    }
    return out as Partial<FlagDefinition>;
};

/** Separa el motivo (va al registro, no a la función) del resto del cuerpo. */
const split = (body: unknown): { reason?: string; fields: Record<string, unknown> } => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Faltan datos');
    const { reason, ...fields } = body as Record<string, unknown>;
    if (reason === undefined || reason === '') return { fields };
    return { reason: text(reason, 'El motivo', 300), fields };
};

export const parseNewFlag = (body: unknown): { flag: FlagDefinition; reason?: string } => {
    const { reason, fields } = split(body);
    // Todo empieza apagado y para nadie más que quien se indique
    const flag = parse({
        enabled: false, platforms: [...FLAG_PLATFORMS], minVersion: null, audience: 'everyone',
        userIds: [], businessIds: [], percentage: 0, reviewBy: null,
        key: undefined, description: undefined, apps: undefined,
        ...fields,
    }) as FlagDefinition;
    return { flag, reason };
};

export const parseFlagChanges = (body: unknown): { changes: Partial<Omit<FlagDefinition, 'key'>>; reason?: string } => {
    const { reason, fields } = split(body);
    if ('key' in fields) fail('La clave no se puede cambiar');
    if (Object.keys(fields).length === 0) fail('No hay cambios que guardar');
    return { changes: parse(fields), reason };
};
