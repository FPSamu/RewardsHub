/**
 * Mongoose Business model
 *
 * This module defines the schema and the typed interface for business documents.
 * It mirrors the `User` model structure but is stored in a separate collection.
 */
import { Schema, model, Document } from 'mongoose';
import { accountBlockSchema, IAccountBlock } from './accountBlock.schema';
import { IRotatedRefreshToken, rotatedRefreshTokenSchema } from './rotatedRefreshToken.schema';

export interface ILocation {
    _id?: any;
    name?: string;
    address: string;
    latitude: number;
    longitude: number;
    formattedAddress?: string;
    isMain?: boolean;
}

export interface IBusiness extends Document {
    _id: any;
    username: string;
    email: string;
    passHash: string;
    status: 'active' | 'inactive';
    address?: string;
    locations?: ILocation[];
    logoUrl?: string;
    timezone: string; // IANA timezone name (e.g. "America/Mexico_City")
    createdAt: Date;
    refreshTokens?: string[];
    rotatedRefreshTokens?: IRotatedRefreshToken[];
    isVerified: boolean;
    verificationToken?: string;
    resetPasswordToken?: string;
    resetPasswordExpires?: Date;
    adminPinHash?: string;        // bcrypt hash of the admin PIN
    isAdminPinTemporary?: boolean; // true until the business changes it
    googleUid?: string;
    branchPassHash?: string;      // contraseña de sucursal para acceso de cajeros (sin Google)
    isInternal?: boolean;         // cuenta de prueba o del equipo: no cuenta en las métricas
    block?: IAccountBlock | null; // suspendida desde el panel; no confundir con status
}

const locationSchema = new Schema<ILocation>(
    {
        name: { type: String },
        address: { type: String, required: true },
        latitude: { type: Number, required: true },
        longitude: { type: Number, required: true },
        formattedAddress: { type: String },
        isMain: { type: Boolean, default: false }
    }
);

const businessSchema = new Schema<IBusiness>(
    {
        username: { type: String, required: true },
        email: { type: String, required: true, unique: true, index: true },
        passHash: { type: String, required: true },
        status: { type: String, enum: ['active', 'inactive'], default: 'inactive' },
        // address: { type: String },
        locations: { type: [locationSchema], default: [] },
        logoUrl: { type: String },
        timezone: { type: String, default: 'UTC' },
        createdAt: { type: Date, default: Date.now },
        refreshTokens: { type: [String], default: [] },
        rotatedRefreshTokens: { type: [rotatedRefreshTokenSchema], default: [] },
        isVerified: { type: Boolean, default: false },
        verificationToken: { type: String },
        resetPasswordToken: { type: String },
        resetPasswordExpires: { type: Date },
        adminPinHash: { type: String },
        isAdminPinTemporary: { type: Boolean, default: false },
        googleUid: { type: String },
        branchPassHash: { type: String },
        isInternal: { type: Boolean },
        block: { type: accountBlockSchema },
    },
    { timestamps: false }
);

businessSchema.index({ 'locations.latitude': 1, 'locations.longitude': 1 });

businessSchema.virtual('id').get(function (this: IBusiness) {
    return this._id.toString();
});

/**
 * Middleware para detectar cambios en isVerified
 * Esto nos ayudará a diagnosticar por qué isVerified cambia automáticamente
 */
businessSchema.pre('save', function (next) {
    if (this.isModified('isVerified')) {
        const wasVerified = this.get('isVerified', null, { getters: false });
        console.log('⚠️  [BUSINESS MODEL] isVerified está siendo modificado:', {
            email: this.email,
            businessId: this._id,
            from: wasVerified,
            to: this.isVerified,
            timestamp: new Date().toISOString(),
            stack: new Error().stack?.split('\n').slice(0, 5).join('\n')
        });
    }
    next();
});

businessSchema.pre('findOneAndUpdate', function (next) {
    const update = this.getUpdate() as any;
    if (update && update.$set && 'isVerified' in update.$set) {
        console.log('⚠️  [BUSINESS MODEL] isVerified siendo actualizado via findOneAndUpdate:', {
            newValue: update.$set.isVerified,
            timestamp: new Date().toISOString(),
            stack: new Error().stack?.split('\n').slice(0, 5).join('\n')
        });
    }
    next();
});

businessSchema.set('toJSON', {
    virtuals: true,
    transform: (_doc: any, ret: any) => {
        delete ret._id;
        delete ret.__v;
        delete ret.passHash;
        delete ret.branchPassHash;
        delete ret.isInternal;
        delete ret.block;
        if (ret.refreshTokens) delete ret.refreshTokens;
        if (ret.rotatedRefreshTokens) delete ret.rotatedRefreshTokens;
    },
});

/**
 * Collection name resolution.
 * The user requested the env key `BUSINESSES_COLLECTOIN` (note: possible typo).
 * We'll support that exact key plus a corrected `BUSINESSES_COLLECTION` and
 * fall back to `DB_COLLECTION` if provided.
 */
const rawCollection = process.env.BUSINESSES_COLLECTION;
const collectionName = rawCollection ? rawCollection.replace(/^['"]|['"]$/g, '') : undefined;

export const BusinessModel = model<IBusiness>('Business', businessSchema, collectionName);
