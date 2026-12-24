import { Schema } from 'mongoose';

/**
 * Suspensión de una cuenta desde el panel de la plataforma.
 *
 * Va aparte de `status`, que sigue a la suscripción: un pago lo pone en
 * 'active' y desbloquearía al negocio sin que nadie lo decidiera.
 */
export interface IAccountBlock {
    at: Date;
    /** Interno: nunca se le muestra a la persona. */
    reason: string;
    /** uid de Firebase de quien bloqueó. */
    by: string;
}

export const accountBlockSchema = new Schema<IAccountBlock>(
    {
        at: { type: Date, required: true },
        reason: { type: String, required: true },
        by: { type: String, required: true },
    },
    { _id: false }
);
