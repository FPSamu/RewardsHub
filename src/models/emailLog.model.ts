/**
 * EmailLog model
 *
 * Un registro por cada correo que intenta enviar sendEmail. Nunca guarda el
 * asunto ni el contenido: llevan PIN y enlaces para restablecer la contraseña.
 */
import { Schema, model, Types } from 'mongoose';

export const EMAIL_TYPES = ['verification', 'password_reset', 'admin_pin', 'reward_reminder', 'rewards_summary'] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];

/** `accepted`: el servidor de correo lo recibió. No prueba que haya llegado. */
export const EMAIL_RESULTS = ['accepted', 'failed'] as const;
export type EmailResult = (typeof EMAIL_RESULTS)[number];

const RETENTION_DAYS = 90;

export interface IEmailLog {
    type: EmailType;
    recipient: string;
    accountType: 'customer' | 'business';
    /** null si ninguna cuenta tiene ese correo. */
    accountId: Types.ObjectId | null;
    result: EmailResult;
    /** Solo códigos, como "EAUTH 535": el mensaje del servidor puede citar el correo. */
    errorCode?: string;
    createdAt: Date;
}

const emailLogSchema = new Schema<IEmailLog>(
    {
        type: { type: String, enum: EMAIL_TYPES, required: true },
        recipient: { type: String, required: true },
        accountType: { type: String, enum: ['customer', 'business'], required: true },
        accountId: { type: Schema.Types.ObjectId, default: null },
        result: { type: String, enum: EMAIL_RESULTS, required: true },
        errorCode: { type: String },
        createdAt: { type: Date, default: Date.now },
    },
    { collection: 'emailLog' }
);

emailLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

export const EmailLogModel = model<IEmailLog>('EmailLog', emailLogSchema);
