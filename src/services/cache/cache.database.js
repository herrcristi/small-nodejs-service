/**
 * Database: the changes of the collections whose objects are cached (the cache has no collection of its own)
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');
const DbChangeStreamUtils = require('../../core/utils/db-change-stream.utils.js');

const Private = {
  DB: null,

  /**
   * the changes that are asked: the ones of the objects that may be cached (not the new ones: nobody read them before),
   * and a collection that was dropped
   * only what tells the version of a changed object, never the object: the next read caches it
   */
  getPipeline: (collectionNames) => {
    const operationType = { $in: ['update', 'replace', 'delete', 'drop'] };
    const projection = { operationType: 1, ns: 1, documentKey: 1, 'updateDescription.updatedFields.modifiedCount': 1 };
    return [{ $match: { operationType, 'ns.coll': { $in: collectionNames } } }, { $project: projection }];
  },
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nCache database inited');
  },

  /**
   * follow the changes of the objects of these collections (DbChangeStreamUtils.follow): handlers { onOpen, onChange,
   * onLost }
   */
  followChanges: (collectionNames, handlers) => {
    const pipeline = Private.getPipeline(collectionNames);
    const options = { maxTimeMS: DBMgr.getMaxTimeMS() };
    return DbChangeStreamUtils.follow(Private.DB, pipeline, handlers, options);
  },
};

module.exports = { ...Public };
