/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const AdminsConstants = require('./admins.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nAdmins database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting admins collection. Stack: ${new Error().stack}`);
      return null;
    }

    // admins collections are per tenant
    let collName = AdminsConstants.ServiceName + `_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its admins with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection admins_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the admins collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = AdminsConstants.ServiceName + `_${_ctx.tenantID}`;
    return await DBMgr.dropCollection(Private.DB, collName, _ctx);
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
    await coll?.createIndex({ id: 1 }, { unique: true });

    await coll?.createIndex({ 'user.id': 1 }, {});

    // the admins sorted by name; with the id, the ones with the same name have the same order in every page
    await coll?.createIndex({ 'user.name': 1, id: 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
