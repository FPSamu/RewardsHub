import { FLAG_PLATFORMS } from '../models/featureFlag.model';
import { CardContent } from '../models/homeCard.model';
import { fail, isDay, subset, text } from './panelInput';

const optional = (value: unknown, parse: (value: unknown) => string): string | null =>
    (value === null || value === undefined || value === '' ? null : parse(value));

/** Solo https, y sin usuario en la dirección: https://banco.com@otro.com abre otro.com. */
const link = (name: string) => (value: unknown): string => {
    const raw = text(value, name, 500);
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return fail(`${name} no es una dirección válida`);
    }
    if (url.protocol !== 'https:') return fail(`${name} debe empezar con https://`);
    if (url.username || url.password || !url.hostname.includes('.')) return fail(`${name} no es una dirección válida`);
    return url.href;
};

const day = (value: unknown, name: string): string => (isDay(value) ? value : fail(`${name} debe ser una fecha`));

const parsers: { [K in keyof CardContent]: (value: unknown) => CardContent[K] } = {
    title: (v) => text(v, 'El título', 60),
    text: (v) => optional(v, (t) => text(t, 'El texto', 200)),
    imageUrl: (v) => optional(v, link('La imagen')),
    buttonLabel: (v) => optional(v, (t) => text(t, 'El texto del botón', 24)),
    buttonUrl: (v) => optional(v, link('El enlace del botón')),
    platforms: (v) => subset(v, FLAG_PLATFORMS, 'plataformas'),
    startDay: (v) => day(v, 'El primer día'),
    endDay: (v) => day(v, 'El último día'),
    isActive: (v) => (typeof v === 'boolean' ? v : fail('isActive debe ser verdadero o falso')),
};

/** Valida una tarjeta completa. Al editar recibe la guardada con los cambios encima. */
export const parseCard = (input: Record<string, unknown>, today: string): CardContent => {
    const unknown = Object.keys(input).find((field) => !Object.prototype.hasOwnProperty.call(parsers, field));
    if (unknown) fail(`Campo desconocido: ${unknown.slice(0, 50)}`);
    const card = Object.fromEntries(
        Object.entries(parsers).map(([field, parse]) => [field, parse(input[field])])
    ) as unknown as CardContent;

    if (Boolean(card.buttonLabel) !== Boolean(card.buttonUrl)) fail('El botón necesita texto y enlace');
    if (card.endDay < card.startDay) fail('El último día no puede ser anterior al primero');
    if (card.isActive && card.endDay < today) fail('El último día ya pasó. Elige uno a partir de hoy');
    return card;
};
