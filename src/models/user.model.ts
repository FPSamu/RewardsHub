import { Schema, model, Document } from 'mongoose';
import { accountBlockSchema, IAccountBlock } from './accountBlock.schema';
import { IRotatedRefreshToken, rotatedRefreshTokenSchema } from './rotatedRefreshToken.schema';

export interface IUser extends Document {
    /** underlying MongoDB _id field */
    _id: any;
    username: string;
    email: string;
    passHash: string;
    profilePicture?: string;
    isVerified: boolean;
    createdAt: Date;
    refreshTokens?: string[];
    rotatedRefreshTokens?: IRotatedRefreshToken[];
    verificationToken?: string;
    resetPasswordToken?: string;
    resetPasswordExpires?: Date;
    googleUid?: string;
    fcmToken?: string;
    /** Cuenta de prueba o del equipo: no cuenta en las métricas. Se marca desde el panel de la plataforma. */
    isInternal?: boolean;
    /** Cuenta suspendida desde el panel de la plataforma. */
    block?: IAccountBlock | null;
}

const userSchema = new Schema<IUser>(
    {
        username: { type: String, required: true },
        email: { type: String, required: true, unique: true, index: true },
        passHash: { type: String, required: true },
        profilePicture: { type: String },
        createdAt: { type: Date, default: Date.now },
        refreshTokens: { type: [String], default: [] },
        rotatedRefreshTokens: { type: [rotatedRefreshTokenSchema], default: [] },
        isVerified: { type: Boolean, default: false },
        verificationToken: { type: String },
        resetPasswordToken: { type: String },
        resetPasswordExpires: { type: Date },
        googleUid: { type: String },
        fcmToken: { type: String },
        isInternal: { type: Boolean },
        block: { type: accountBlockSchema },
    },
    { timestamps: false }
);

/**
 * Virtual `id` for convenience that returns the string form of _id.
 */
userSchema.virtual('id').get(function (this: IUser) {
    return this._id.toString();
});

/**
 * Middleware para detectar cambios en isVerified
 * Esto nos ayudará a diagnosticar por qué isVerified cambia automáticamente
 */
userSchema.pre('save', function (next) {
    if (this.isModified('isVerified')) {
        const wasVerified = this.get('isVerified', null, { getters: false });
        console.log('⚠️  [USER MODEL] isVerified está siendo modificado:', {
            email: this.email,
            userId: this._id,
            from: wasVerified,
            to: this.isVerified,
            timestamp: new Date().toISOString(),
            stack: new Error().stack?.split('\n').slice(0, 5).join('\n')
        });
    }
    next();
});

userSchema.pre('findOneAndUpdate', function (next) {
    const update = this.getUpdate() as any;
    if (update && update.$set && 'isVerified' in update.$set) {
        console.log('⚠️  [USER MODEL] isVerified siendo actualizado via findOneAndUpdate:', {
            newValue: update.$set.isVerified,
            timestamp: new Date().toISOString(),
            stack: new Error().stack?.split('\n').slice(0, 5).join('\n')
        });
    }
    next();
});

/**
 * toJSON transform hides internal fields and the password hash when
 * documents are serialized to JSON (e.g. when returned from controllers).
 */
userSchema.set('toJSON', {
    virtuals: true,
    transform: (_doc: any, ret: any) => {
        delete ret._id;
        delete ret.__v;
        delete ret.passHash;
        delete ret.isInternal;
        delete ret.block;
        // do not expose refresh tokens in serialized output
        if (ret.refreshTokens) delete ret.refreshTokens;
        if (ret.rotatedRefreshTokens) delete ret.rotatedRefreshTokens;
    },
});

/**
 * Determine the collection name from environment. Support both
 * DB_COLLECTION (existing) and USER_COLLECTION as possible env keys.
 * Trim surrounding quotes if present.
 */
const rawCollection = process.env.USER_COLLECTION;
const collectionName = rawCollection ? rawCollection.replace(/^['"]|['"]$/g, '') : undefined;

export const UserModel = model<IUser>('User', userSchema, collectionName);
