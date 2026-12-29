/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const EventsConstants = require('./events.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nEvents database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    // events can be per portal or per tenant
    let collName = EventsConstants.ServiceName + (_ctx.tenantID ? `_${_ctx.tenantID}` : '');

    await Public.createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },

  /**
   * drop the collection of a tenant (a school that was deleted): its events with their indexes; a tenant is required
   * (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> the collection events_school1 is dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the events collection';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const collName = EventsConstants.ServiceName + `_${_ctx.tenantID}`;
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
    await coll?.createIndex({ createdTimestamp: -1 });
    await coll?.createIndex({ severity: 1 });
    await coll?.createIndex({ messageID: 1 });
    await coll?.createIndex({ 'target.id': 1 });
    await coll?.createIndex({ 'target.name': 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
