/**
 * Database: the changes of the collections whose objects are cached (the cache has no collection of its own)
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');
const DbChangeStreamUtils = require('../../core/utils/db-change-stream.utils.js');

const CacheConstants = require('./cache.constants.js');

const Private = {
  DB: null,

  /**
   * the changes that are asked: the ones of the objects (and a collection that was dropped: a deleted school), in the
   * collections of the cached services: 'users', 'schools', 'students_<school id>', ...
   */
  getPipeline: () => {
    const schoolCollections = `^(${CacheConstants.SchoolServices.join('|')})_`; // ^(admins|students|...)_
    return [
      {
        $match: {
          operationType: { $in: ['insert', 'update', 'replace', 'delete', 'drop'] },
          $or: [{ 'ns.coll': { $in: CacheConstants.GlobalServices } }, { 'ns.coll': { $regex: schoolCollections } }],
        },
      },
      // the changed object is in the change (fullDocument): its changed fields are not sent a second time
      { $project: { updateDescription: 0 } },
    ];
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
   * follow the changes of the objects (DbChangeStreamUtils.follow): handlers { onOpen, onChange, onLost }
   */
  followChanges: (handlers) => {
    const pipeline = Private.getPipeline();
    const options = { maxTimeMS: DBMgr.getMaxTimeMS() };
    return DbChangeStreamUtils.follow(Private.DB, pipeline, handlers, options);
  },
};

module.exports = { ...Public };
