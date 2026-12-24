/**
 * FeatureFlag model
 *
 * Enciende o apaga funciones que ya vienen en el código. La evaluación vive en
 * featureFlag.service.ts (evaluateFlag); aquí solo se guarda la definición.
 */
import { Schema, model, Types } from 'mongoose';

export const FLAG_APPS = ['client_app', 'business_app', 'web', 'server'] as const;
export const FLAG_PLATFORMS = ['ios', 'android'] as const;
export const FLAG_AUDIENCES = ['everyone', 'selected', 'percentage'] as const;

export type FlagApp = (typeof FLAG_APPS)[number];
export type FlagPlatform = (typeof FLAG_PLATFORMS)[number];
export type FlagAudience = (typeof FLAG_AUDIENCES)[number];

/** Definición de una función, sin nada de Mongoose. */
export interface FlagDefinition {
    key: string;
    description: string;
    /** Interruptor principal: apagado es apagado para todos. */
    enabled: boolean;
    apps: FlagApp[];
    /** Solo aplica a las apps móviles, igual que minVersion. */
    platforms: FlagPlatform[];
    minVersion: string | null;
    audience: FlagAudience;
    userIds: string[];
    businessIds: string[];
    percentage: number;
    /** AAAA-MM-DD: cuándo revisar si la función ya se puede quitar. */
    reviewBy: string | null;
}

interface IFeatureFlag extends Omit<FlagDefinition, 'userIds' | 'businessIds'> {
    userIds: Types.ObjectId[];
    businessIds: Types.ObjectId[];
}

const featureFlagSchema = new Schema<IFeatureFlag>(
    {
        key: { type: String, required: true, unique: true, immutable: true },
        description: { type: String, required: true },
        enabled: { type: Boolean, required: true, default: false },
        apps: { type: [String], enum: FLAG_APPS, required: true },
        platforms: { type: [String], enum: FLAG_PLATFORMS, required: true },
        minVersion: { type: String, default: null },
        audience: { type: String, enum: FLAG_AUDIENCES, required: true, default: 'everyone' },
        userIds: { type: [Schema.Types.ObjectId], default: [] },
        businessIds: { type: [Schema.Types.ObjectId], default: [] },
        percentage: { type: Number, min: 0, max: 100, default: 0 },
        reviewBy: { type: String, default: null },
    },
    { timestamps: true, collection: 'featureFlags' }
);

export const FeatureFlagModel = model<IFeatureFlag>('FeatureFlag', featureFlagSchema);
