/**
 * Caché en memoria con vencimiento. Las peticiones simultáneas comparten la misma
 * carga, y un error no se guarda.
 */
export const createTtlCache = <T>(ttlMs: number) => {
    const entries = new Map<string, { value: Promise<T>; expiresAt: number }>();
    return {
        get(key: string, load: () => Promise<T>): Promise<T> {
            const hit = entries.get(key);
            if (hit && hit.expiresAt > Date.now()) return hit.value;
            // Mientras carga no vence
            const entry = { value: load(), expiresAt: Infinity };
            entries.set(key, entry);
            entry.value.then(
                () => { entry.expiresAt = Date.now() + ttlMs; },
                () => { if (entries.get(key) === entry) entries.delete(key); }
            );
            return entry.value;
        },
        clear: () => entries.clear(),
    };
};
