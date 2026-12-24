/** Validación de lo que llega del panel de la plataforma. */

/** Error con un mensaje que el panel puede mostrar tal cual. */
export class PanelInputError extends Error {}

export const fail = (message: string): never => {
    throw new PanelInputError(message);
};

export const text = (value: unknown, name: string, max: number): string => {
    if (typeof value !== 'string' || !value.trim()) return fail(`${name} es obligatorio`);
    if (value.trim().length > max) return fail(`${name} admite hasta ${max} caracteres`);
    return value.trim();
};

export const subset = <T extends string>(value: unknown, allowed: readonly T[], name: string): T[] => {
    if (!Array.isArray(value) || value.length === 0) return fail(`Elige al menos un valor en ${name}`);
    if (!value.every((v) => allowed.includes(v))) return fail(`${name} tiene un valor desconocido`);
    return allowed.filter((a) => value.includes(a));
};

/** ¿Es una fecha real en formato AAAA-MM-DD? */
export const isDay = (value: unknown): value is string =>
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
