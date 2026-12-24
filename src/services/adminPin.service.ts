import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { BusinessModel } from '../models/business.model';
import { PlatformAuditLogModel } from '../models/platformAuditLog.model';
import { sendAdminPinEmail } from './email.service';
import { AuditActor } from './featureFlag.service';

export const SALT_ROUNDS = 10;

/** Generates a random alphanumeric PIN of given length */
export const generateRandomPin = (length = 8): string => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars (0/O, 1/I)
    return Array.from({ length }, () => chars[crypto.randomInt(chars.length)]).join('');
};

export class PinEmailError extends Error {}

/**
 * Manda un PIN temporal al negocio. Devuelve su correo, o null si no existe.
 * Con `actor` (panel de la plataforma) queda en el registro, sin el PIN.
 */
export const sendTemporaryPin = async (businessId: string, actor?: AuditActor): Promise<string | null> => {
    const business = await BusinessModel.findById(businessId, { username: 1, email: 1 }).lean();
    if (!business) return null;

    const tempPin = generateRandomPin();
    const update = { $set: { adminPinHash: await bcrypt.hash(tempPin, SALT_ROUNDS), isAdminPinTemporary: true } };

    // Primero el correo: si falla, el PIN anterior sigue valiendo y no queda
    // guardado uno nuevo que nadie conoce.
    try {
        await sendAdminPinEmail(business.email, business.username, tempPin);
    } catch (err: any) {
        throw new PinEmailError(err?.message);
    }

    if (!actor) {
        await BusinessModel.updateOne({ _id: businessId }, update);
    } else {
        await mongoose.connection.transaction(async (session) => {
            await BusinessModel.updateOne({ _id: businessId }, update, { session });
            await PlatformAuditLogModel.create([{
                ...actor, action: 'business.temporaryPin', targetType: 'business', targetId: businessId,
            }], { session });
        });
    }
    console.log(`🔑 [AdminPin] Temp PIN generated for business: ${business.username} (${business.email})`);
    return business.email;
};
