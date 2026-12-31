/**
 * Users auth: the database of the local logins (the hashes of the passwords)
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const UsersAuthConstants = require('./users-auth.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init: only when the local provider is used (UsersAuthServiceLocal.init opens it; another provider keeps the
   * passwords itself and never opens it)
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nUsers Auth database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    let collName = UsersAuthConstants.ServiceName;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * index
   */
  createIndexes: async (collName, _ctx) => {
    let addIndex = await DBMgr.addIndexes(Private.DB, collName, _ctx);
    if (!addIndex) {
      return;
    }

    let coll = Private.DB?.collection(collName);
    await coll?.createIndex({ id: 1 }, { unique: true }); // id is the email
    await coll?.createIndex({ userID: 1 }); // the logins of the deleted users (a resync)

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
