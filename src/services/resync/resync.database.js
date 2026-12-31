/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const ResyncConstants = require('./resync.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nResync database inited');
  },

  /**
   * get collection: the failed notifications of a tenant
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting resync collection. Stack: ${new Error().stack}`);
      return null;
    }

    // the collections are per tenant
    const collName = `${ResyncConstants.ServiceName}_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * get the global collection: a record for each school, and one for each of its target services (the timer reads only
   * this one to know what it has to do)
   */
  globalCollection: async (_ctx) => {
    const collName = ResyncConstants.DB.GlobalName;

    await Public.createGlobalIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted), with its indexes; a tenant is required (a school that
   * is already dropped is not an error)
   * example: { tenantID: 'school1' }: the collection resync_school1 is dropped
   *   returns { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the resync collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    return await DBMgr.dropCollection(Private.DB, `${ResyncConstants.ServiceName}_${_ctx.tenantID}`, _ctx);
  },

  /**
   * index: the notifications; there are only a few of them, and they are read all, so the reads need no other index
   */
  createIndexes: async (collName, _ctx) => {
    const addIndex = await DBMgr.addIndexes(Private.DB, collName, _ctx);
    if (!addIndex) {
      return;
    }

    const coll = Private.DB?.collection(collName);
    await coll?.createIndex({ id: 1 }, { unique: true });
    await coll?.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // the database removes the old ones

    console.log(`\nIndexes added for ${collName}`);
  },

  /**
   * index: the global collection
   */
  createGlobalIndexes: async (collName, _ctx) => {
    const addIndex = await DBMgr.addIndexes(Private.DB, collName, _ctx);
    if (!addIndex) {
      return;
    }

    const coll = Private.DB?.collection(collName);
    await coll?.createIndex({ id: 1 }, { unique: true });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
