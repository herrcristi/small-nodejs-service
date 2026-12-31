/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const GroupsConstants = require('./groups.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nGroups database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting groups collection. Stack: ${new Error().stack}`);
      return null;
    }

    // groupes collections are per tenant
    let collName = GroupsConstants.ServiceName + `_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its groups with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection groups_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the groups collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = GroupsConstants.ServiceName + `_${_ctx.tenantID}`;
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
    await coll?.createIndex({ name: 1 }, { unique: true });

    // the references that many objects can have, with the id: the ids of these objects are read only from the index
    // (DbOpsUtils.getIDs)
    await coll?.createIndex({ 'students.id': 1, id: 1 });
    await coll?.createIndex({ 'schedules.id': 1, id: 1 });

    // the groups that a resync has just changed (DbOpsUtils.putManyReferences)
    await coll?.createIndex({ lastChangedUuid: 1, id: 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
