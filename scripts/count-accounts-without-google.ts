/**
 * SOLO LECTURA. Cuenta las cuentas de clientes y negocios sin googleUid.
 *
 * Sirve para decidir el cambio de login: hoy se busca la cuenta por el correo
 * del token de Firebase; el plan es buscarla por googleUid y vincular las que
 * no lo tienen solo si el correo del token está verificado.
 *
 *   npm run count-accounts-without-google     # base de MONGO_URI / DB_NAME
 *
 * Solo imprime totales: ni correos ni ids. No crea colecciones ni índices.
 */
import dotenv from 'dotenv';
dotenv.config(); // antes de los modelos: leen el nombre de la colección al importarse

import mongoose from 'mongoose';
import { UserModel } from '../src/models/user.model';
import { BusinessModel } from '../src/models/business.model';

export interface AccountCounts {
    total: number;
    withGoogleUid: number;
    withoutGoogleUid: number;
}

const WITHOUT_UID = { $or: [{ googleUid: { $exists: false } }, { googleUid: null }, { googleUid: '' }] };

const countAccounts = async (model: mongoose.Model<any>): Promise<AccountCounts> => {
    const [total, withoutGoogleUid] = await Promise.all([
        model.countDocuments({}),
        model.countDocuments(WITHOUT_UID),
    ]);
    return { total, withGoogleUid: total - withoutGoogleUid, withoutGoogleUid };
};

export const countAccountsWithoutGoogle = async () => ({
    clientes: await countAccounts(UserModel),
    negocios: await countAccounts(BusinessModel),
});

const main = async () => {
    const uri = process.env.MONGO_URI;
    if (!uri) throw new Error('MONGO_URI no está configurada');

    await mongoose.connect(uri, { dbName: process.env.DB_NAME, autoIndex: false, autoCreate: false });
    try {
        console.log(`Base: ${mongoose.connection.db?.databaseName}`);
        console.table(await countAccountsWithoutGoogle());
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
