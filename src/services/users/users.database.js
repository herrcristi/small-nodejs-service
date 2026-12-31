/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const UsersConstants = require('./users.constants.js');

const Private = {
  DB: null,
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nUsers database inited');
  },

  /**
   * get collection
   */
  collection: async (_ctx) => {
    let collName = UsersConstants.ServiceName;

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
    await coll?.createIndex({ id: 1 }, { unique: true });
    await coll?.createIndex({ email: 1 }, { unique: true });

    // the users sorted by name; with the id, the ones with the same name have the same order in every page
    await coll?.createIndex({ name: 1, id: 1 });

    // the references that many objects can have, with the id: the ids of these objects are read only from the index
    // (DbOpsUtils.getIDs)
    await coll?.createIndex({ 'schools.id': 1, id: 1 });

    // the users that have a role in a school (the resync of the admins, professors and students; the list of the admins
    // of a school): only these ones are read, and not all the users of the school
    await coll?.createIndex({ 'schools.id': 1, 'schools.roles': 1, id: 1 });

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
