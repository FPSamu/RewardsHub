/** evaluateFlag es pura: se prueba sin base de datos. */
import { DEFAULT_FLAGS } from '../src/config/featureFlags';
import { FlagDefinition } from '../src/models/featureFlag.model';
import { evaluateFlag, FlagContext, rolloutPosition } from '../src/services/featureFlag.service';

const ANA = 'a'.repeat(24);
const LUIS = 'b'.repeat(24);

const flag = (extra: Partial<FlagDefinition> = {}): FlagDefinition => ({
    key: 'nueva_funcion', description: 'x', enabled: true, apps: ['client_app', 'web', 'server'],
    platforms: ['ios', 'android'], minVersion: null, audience: 'everyone',
    userIds: [], businessIds: [], percentage: 0, reviewBy: null, ...extra,
});
const ios = (extra: Partial<FlagContext> = {}): FlagContext => ({ app: 'client_app', platform: 'ios', version: '1.2.3', ...extra });

describe('evaluateFlag', () => {
    it('apagada es apagada para todos', () => {
        expect(evaluateFlag(flag({ enabled: false }), ios())).toBe(false);
        expect(evaluateFlag(flag({ enabled: false, audience: 'selected', userIds: [ANA] }), ios({ userId: ANA }))).toBe(false);
    });

    it('solo en las apps y plataformas indicadas', () => {
        expect(evaluateFlag(flag(), ios())).toBe(true);
        expect(evaluateFlag(flag(), ios({ app: 'business_app' }))).toBe(false);
        expect(evaluateFlag(flag({ platforms: ['android'] }), ios())).toBe(false);
        expect(evaluateFlag(flag(), ios({ platform: undefined }))).toBe(false);
    });

    it.each([
        ['1.2.3', '1.2.3', true], ['1.2.3+6', '1.2.3', true], ['1.10.0', '1.9.0', true], ['2', '1.9.9', true],
        ['1.2.2', '1.2.3', false], ['1.2', '1.2.1', false], ['basura', '1.0.0', false], [undefined, '1.0.0', false],
    ])('versión %s con mínima %s: %s', (version, minVersion, expected) => {
        expect(evaluateFlag(flag({ minVersion }), ios({ version }))).toBe(expected);
    });

    it('la web y el servidor no tienen plataforma ni versión mínima', () => {
        const f = flag({ platforms: ['ios'], minVersion: '9.0.0' });
        expect(evaluateFlag(f, { app: 'web' })).toBe(true);
        expect(evaluateFlag(f, { app: 'server' })).toBe(true);
    });

    it('selected: sí para esa cuenta, no para otras ni sin sesión', () => {
        const f = flag({ audience: 'selected', userIds: [ANA], businessIds: [LUIS] });
        expect(evaluateFlag(f, ios({ userId: ANA }))).toBe(true);
        expect(evaluateFlag(f, ios({ userId: LUIS }))).toBe(false);
        expect(evaluateFlag(f, ios({ businessId: LUIS }))).toBe(true);
        expect(evaluateFlag(f, ios())).toBe(false);
    });

    it('percentage: estable por persona, y quien ya la tiene no la pierde al subir', () => {
        const people = Array.from({ length: 2000 }, (_, i) => i.toString(16).padStart(24, '0'));
        const on = (percentage: number) => people.filter((userId) => evaluateFlag(flag({ audience: 'percentage', percentage }), ios({ userId })));
        const ten = on(10);
        expect(on(10)).toEqual(ten);
        expect(ten.length).toBeGreaterThan(140);
        expect(ten.length).toBeLessThan(260);
        const thirty = new Set(on(30));
        expect(ten.every((id) => thirty.has(id))).toBe(true);
        expect(on(0)).toHaveLength(0);
        expect(on(100)).toHaveLength(people.length);
        expect(evaluateFlag(flag({ audience: 'percentage', percentage: 100 }), ios())).toBe(false);
        expect(rolloutPosition('a', ANA)).not.toBe(rolloutPosition('b', ANA));
    });

    it('valores de fábrica: solo el push diario empieza encendido', () => {
        expect(DEFAULT_FLAGS.map((f) => [f.key, f.enabled])).toEqual([
            ['daily_engagement_push', true], ['business_campaigns', false], ['notification_center', false],
        ]);
    });
});
