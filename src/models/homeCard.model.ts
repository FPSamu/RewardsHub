/**
 * HomeCard model
 *
 * Tarjeta del inicio de la app de clientes, que se crea desde el panel sin
 * publicar versión. Los días son AAAA-MM-DD de la Ciudad de México, y se ve
 * desde el inicio de startDay hasta el final de endDay.
 */
import { Schema, model } from 'mongoose';
import { FLAG_PLATFORMS, FlagPlatform } from './featureFlag.model';

export interface CardContent {
    title: string;
    text: string | null;
    imageUrl: string | null;
    buttonLabel: string | null;
    buttonUrl: string | null;
    platforms: FlagPlatform[];
    startDay: string;
    endDay: string;
    /** Publicada. Apagarla la quita antes de su fecha final. */
    isActive: boolean;
}

const homeCardSchema = new Schema<CardContent>(
    {
        title: { type: String, required: true },
        text: { type: String, default: null },
        imageUrl: { type: String, default: null },
        buttonLabel: { type: String, default: null },
        buttonUrl: { type: String, default: null },
        platforms: { type: [String], enum: FLAG_PLATFORMS, required: true },
        startDay: { type: String, required: true },
        endDay: { type: String, required: true },
        isActive: { type: Boolean, required: true },
    },
    { timestamps: true, collection: 'homeCards' }
);

homeCardSchema.index({ endDay: -1 });

export const HomeCardModel = model<CardContent>('HomeCard', homeCardSchema);
