/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const SchedulesConstants = require('./schedules.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nSchedules database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting schedules collection. Stack: ${new Error().stack}`);
      return null;
    }

    // schedules collections are per tenant
    let collName = SchedulesConstants.ServiceName + `_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its schedules with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection schedules_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the schedules collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = SchedulesConstants.ServiceName + `_${_ctx.tenantID}`;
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
    await coll?.createIndex({ 'class.id': 1, id: 1 });
    await coll?.createIndex({ 'schedules.location.id': 1, id: 1 });
    await coll?.createIndex({ 'groups.id': 1, id: 1 });
    await coll?.createIndex({ 'professors.id': 1, id: 1 });
    await coll?.createIndex({ 'students.id': 1, id: 1 });

    await coll?.createIndex({ 'groups.students.id': 1 }, {}); // the schedules that a student attends by its groups

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
