/**
 * PushLog model
 *
 * Totales de cada envío de notificaciones, sin datos de quién las recibió.
 * NotificationLog no sirve de historial: se borra a los 3 días.
 */
import { Schema, model, Types } from 'mongoose';

export interface IPushLog {
    /** `engagement`: el mismo mensaje para todos. `rewards`: avisos de recompensas, cada uno distinto. */
    type: 'engagement' | 'rewards';
    /** Negocio que pidió el envío; null si fue el envío diario. */
    businessId: Types.ObjectId | null;
    title: string | null;
    body: string | null;
    accepted: number;
    failed: number;
    createdAt: Date;
}

const pushLogSchema = new Schema<IPushLog>(
    {
        type: { type: String, enum: ['engagement', 'rewards'], required: true },
        businessId: { type: Schema.Types.ObjectId, default: null },
        title: { type: String, default: null },
        body: { type: String, default: null },
        accepted: { type: Number, required: true },
        failed: { type: Number, required: true },
        createdAt: { type: Date, default: Date.now },
    },
    { collection: 'pushLog' }
);

pushLogSchema.index({ createdAt: -1 });

export const PushLogModel = model<IPushLog>('PushLog', pushLogSchema);
