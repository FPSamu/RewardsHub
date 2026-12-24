import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { countAccountsWithoutGoogle } from '../scripts/count-accounts-without-google';
import { BusinessModel } from '../src/models/business.model';
import { UserModel } from '../src/models/user.model';

let mongod: MongoMemoryServer;

beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri(), { dbName: 'count-accounts-test' });
}, 120_000);

afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
});

it('cuenta clientes y negocios sin googleUid (ausente, null o vacío)', async () => {
    const doc = (n: number, extra = {}) => ({ username: `n${n}`, email: `n${n}@test.com`, passHash: 'x', ...extra });
    await UserModel.collection.insertMany([
        doc(1, { googleUid: 'a' }), doc(2), doc(3, { googleUid: null }), doc(4, { googleUid: '' }),
    ] as any[]);
    await BusinessModel.collection.insertMany([doc(5, { googleUid: 'b' }), doc(6)] as any[]);

    expect(await countAccountsWithoutGoogle()).toEqual({
        clientes: { total: 4, withGoogleUid: 1, withoutGoogleUid: 3 },
        negocios: { total: 2, withGoogleUid: 1, withoutGoogleUid: 1 },
    });
});
