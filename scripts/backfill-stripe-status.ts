/**
 * Completa stripeStatus y trialEnd en las suscripciones que ya existían.
 *
 * El webhook guardaba las pruebas gratis como 'active', así que un negocio en
 * prueba parecía estar pagando. Solo lee de Stripe; en MongoDB solo escribe esos
 * dos campos, y membershipStatus no cambia.
 *
 *   npm run backfill-stripe-status                          # solo muestra qué cambiaría
 *   npm run backfill-stripe-status -- --apply --db=NOMBRE   # guarda
 *
 * --db debe coincidir con la base conectada, para no escribir en otra por error.
 * Solo imprime totales. Se puede repetir sin problema.
 */
import dotenv from 'dotenv';
dotenv.config(); // antes de los modelos: leen el nombre de la colección al importarse

import mongoose from 'mongoose';
import { stripeDetails } from '../src/helpers/stripeDetails';
import { SubscriptionModel } from '../src/models/subscription.model';
import { getSubscription } from '../src/services/stripe.service';

export interface BackfillResult {
    revisadas: number;
    sinCambios: number;
    porCambiar: number;
    guardadas: number;
    noExistenEnStripe: number;
    conError: number;
    /** Cuántas quedan en cada estado de Stripe. */
    estados: Record<string, number>;
}

export const backfillStripeStatus = async (apply: boolean): Promise<BackfillResult> => {
    const result: BackfillResult = {
        revisadas: 0, sinCambios: 0, porCambiar: 0, guardadas: 0, noExistenEnStripe: 0, conError: 0, estados: {},
    };
    const docs = await SubscriptionModel.find(
        { stripeSubscriptionId: { $exists: true, $nin: [null, ''] } } as any,
        { stripeSubscriptionId: 1, stripeStatus: 1, trialEnd: 1 }
    ).lean();

    for (const doc of docs) {
        result.revisadas++;
        try {
            const details = stripeDetails(await getSubscription(doc.stripeSubscriptionId as string));
            result.estados[details.stripeStatus] = (result.estados[details.stripeStatus] ?? 0) + 1;
            const same = doc.stripeStatus === details.stripeStatus
                && (doc.trialEnd?.getTime() ?? null) === (details.trialEnd?.getTime() ?? null);
            if (same) {
                result.sinCambios++;
                continue;
            }
            result.porCambiar++;
            if (!apply) continue;
            await SubscriptionModel.updateOne({ _id: doc._id }, { $set: details }, { timestamps: false });
            result.guardadas++;
        } catch (err: any) {
            if (err?.code === 'resource_missing') result.noExistenEnStripe++;
            else {
                result.conError++;
                console.error('⚠️ ', err?.code ?? err?.message);
            }
        }
    }
    return result;
};

/** Error si se pidió guardar sin nombrar la base correcta. */
export const checkTarget = (args: string[], database: string | undefined): boolean => {
    if (!args.includes('--apply')) return false;
    const named = args.find((a) => a.startsWith('--db='))?.slice('--db='.length);
    if (!named || named !== database) throw new Error(`Para guardar agrega --db=${database}`);
    return true;
};

const main = async () => {
    const uri = process.env.MONGO_URI;
    if (!uri) throw new Error('MONGO_URI no está configurada');
    if (!process.env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY no está configurada');

    await mongoose.connect(uri, { dbName: process.env.DB_NAME, autoIndex: false, autoCreate: false });
    try {
        const database = mongoose.connection.db?.databaseName;
        const apply = checkTarget(process.argv.slice(2), database);
        console.log(`Base: ${database}. ${apply ? 'Guardando cambios.' : 'Simulación: no se guarda nada.'}`);
        const { estados, ...totals } = await backfillStripeStatus(apply);
        console.table(totals);
        console.table(estados);
    } finally {
        await mongoose.disconnect();
    }
};

if (require.main === module) {
    main().catch((err) => {
        console.error('❌', err?.message ?? err);
        process.exit(1);
    });
}
