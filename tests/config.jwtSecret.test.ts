import { resolveJwtSecret } from '../src/config/jwtSecret';

describe('JWT_SECRET', () => {
    it('usa el valor configurado', () => {
        expect(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'abc' })).toBe('abc');
    });

    it('en producción, sin la variable, lanza', () => {
        expect(() => resolveJwtSecret({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
        expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow(/JWT_SECRET/);
    });

    it('fuera de producción conserva el valor por defecto', () => {
        expect(resolveJwtSecret({ NODE_ENV: 'development' })).toBe('secret');
    });
});
