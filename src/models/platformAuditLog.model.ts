/**
 * PlatformAuditLog model
 *
 * Registro de cada cambio hecho desde el panel de la plataforma. Solo se
 * agregan registros: ningún endpoint los edita ni los borra.
 */
import { Schema, model } from 'mongoose';

export interface IPlatformAuditLog {
    adminUid: string;
    action: string;
    targetType: string;
    targetId: string;
    reason?: string;
    before: unknown;
    after: unknown;
    ip?: string;
    createdAt: Date;
}

const platformAuditLogSchema = new Schema<IPlatformAuditLog>(
    {
        adminUid: { type: String, required: true, immutable: true },
        action: { type: String, required: true, immutable: true },
        targetType: { type: String, required: true, immutable: true },
        targetId: { type: String, required: true, immutable: true },
        reason: { type: String, immutable: true },
        before: { type: Schema.Types.Mixed, default: null, immutable: true },
        after: { type: Schema.Types.Mixed, default: null, immutable: true },
        ip: { type: String, immutable: true },
        createdAt: { type: Date, default: Date.now, immutable: true },
    },
    { collection: 'platformAuditLog', minimize: false }
);

platformAuditLogSchema.index({ createdAt: -1 });

export const PlatformAuditLogModel = model<IPlatformAuditLog>('PlatformAuditLog', platformAuditLogSchema);
