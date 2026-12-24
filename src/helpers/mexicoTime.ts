/**
 * Días de calendario en la Ciudad de México. El servidor corre en UTC: sin esto,
 * una venta de las 7 p. m. contaría para el día siguiente.
 */
export const MEXICO_TZ = 'America/Mexico_City';
export const DAY_MS = 24 * 60 * 60 * 1000;

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: MEXICO_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const offsetFormat = new Intl.DateTimeFormat('en-US', { timeZone: MEXICO_TZ, timeZoneName: 'longOffset' });

/** AAAA-MM-DD en la Ciudad de México. */
export const mexicoDay = (date: Date): string => dayFormat.format(date);

export const addDays = (day: string, amount: number): string =>
    new Date(Date.parse(`${day}T00:00:00Z`) + amount * DAY_MS).toISOString().slice(0, 10);

/** Instante en que empieza ese día. */
export const startOfMexicoDay = (day: string): Date => {
    const zone = offsetFormat.formatToParts(new Date(`${day}T06:00:00Z`)).find((p) => p.type === 'timeZoneName')!.value;
    return new Date(`${day}T00:00:00${zone.replace('GMT', '') || 'Z'}`);
};

/**
 * Los últimos `days` días de calendario, con hoy incluido, y el periodo anterior.
 * El anterior se corta a la misma hora, para no comparar un día a medias con uno completo.
 */
export const calendarPeriods = (days: number, now: Date) => {
    const firstDay = addDays(mexicoDay(now), 1 - days);
    const from = startOfMexicoDay(firstDay);
    const previousFrom = startOfMexicoDay(addDays(firstDay, -days));
    return {
        firstDay,
        current: { $gte: from, $lte: now },
        previous: { $gte: previousFrom, $lte: new Date(previousFrom.getTime() + (now.getTime() - from.getTime())) },
    };
};

/** Las últimas `days` × 24 horas y las anteriores a esas. */
export const rollingPeriods = (days: number, now: Date) => {
    const from = new Date(now.getTime() - days * DAY_MS);
    return {
        current: { $gte: from, $lte: now },
        previous: { $gte: new Date(from.getTime() - days * DAY_MS), $lt: from },
    };
};
