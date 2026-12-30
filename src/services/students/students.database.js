/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const StudentsConstants = require('./students.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nStudents database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting students collection. Stack: ${new Error().stack}`);
      return null;
    }

    // students collections are per tenant
    let collName = StudentsConstants.ServiceName + `_${_ctx.tenantID}`;

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its students with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection students_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the students collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = StudentsConstants.ServiceName + `_${_ctx.tenantID}`;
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

    // the students sorted by name; with the id, the ones with the same name have the same order in every page
    await coll?.createIndex({ 'user.name': 1, id: 1 });

    // the references that many objects can have, with the id: the ids of these objects are read only from the index
    // (DbOpsUtils.getIDs)
    await coll?.createIndex({ 'classes.id': 1, id: 1 });
    await coll?.createIndex({ 'groups.id': 1, id: 1 });
    await coll?.createIndex({ 'schedules.id': 1, id: 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
