/**
 * Secreto con el que se firman los access tokens y los tokens del PIN.
 *
 * En producción es obligatorio: con el valor por defecto cualquiera podría
 * firmar tokens. Se lee al importar el módulo, así que el servidor se detiene
 * al arrancar en vez de quedar en línea con un secreto conocido.
 */
export const resolveJwtSecret = (env: NodeJS.ProcessEnv = process.env): string => {
    if (env.JWT_SECRET) return env.JWT_SECRET;
    if (env.NODE_ENV === 'production') {
        throw new Error('JWT_SECRET no está configurado: es obligatorio en producción');
    }
    return 'secret';
};

export const JWT_SECRET = resolveJwtSecret();
