/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const ProfessorsConstants = require('./professors.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nProfessors database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting professors collection. Stack: ${new Error().stack}`);
      return null;
    }

    // professors collections are per tenant
    let collName = ProfessorsConstants.ServiceName + `_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its professors with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection professors_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the professors collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = ProfessorsConstants.ServiceName + `_${_ctx.tenantID}`;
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

    // the professors sorted by name; with the id, the ones with the same name have the same order in every page
    await coll?.createIndex({ 'user.name': 1, id: 1 });

    // the references that many objects can have, with the id: the ids of these objects are read only from the index
    // (DbOpsUtils.getIDs)
    await coll?.createIndex({ 'classes.id': 1, id: 1 });
    await coll?.createIndex({ 'schedules.id': 1, id: 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
