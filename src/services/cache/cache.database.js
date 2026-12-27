/**
 * Database: the changes of the collections whose objects are cached (the cache has no collection of its own)
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');
const DbChangeStreamUtils = require('../../core/utils/db-change-stream.utils.js');

const CacheConstants = require('./cache.constants.js');

const Private = {
  DB: null,

  /**
   * the collections of these services: { $or: [ ... ] }
   * example: ['users', 'admins', 'students'] -> 'users', and the ones that match ^(admins|students)_
   */
  getCollectionsFilter: (serviceNames) => {
    const globalNames = serviceNames.filter((name) => CacheConstants.GlobalServices.includes(name));
    const schoolNames = serviceNames.filter((name) => CacheConstants.SchoolServices.includes(name));

    const filters = [];
    if (globalNames.length) {
      filters.push({ 'ns.coll': { $in: globalNames } });
    }
    if (schoolNames.length) {
      filters.push({ 'ns.coll': { $regex: `^(${schoolNames.join('|')})_` } });
    }
    return { $or: filters };
  },

  /**
   * the changes that are asked: the ones of the objects that may be cached (not the new ones: nobody read them before),
   * and a collection that was dropped (a deleted school)
   * only what tells the version of a changed object, never the object: most of the changed objects are not read again
   * soon (a class with another name changes all its students), and the next read caches it
   */
  getPipeline: (serviceNames) => {
    const operationType = { $in: ['update', 'replace', 'delete', 'drop'] };
    const collectionsFilter = Private.getCollectionsFilter(serviceNames);
    const projection = { operationType: 1, ns: 1, documentKey: 1, 'updateDescription.updatedFields.modifiedCount': 1 };
    return [{ $match: { operationType, ...collectionsFilter } }, { $project: projection }];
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
   * follow the changes of the objects of these services (DbChangeStreamUtils.follow): handlers { onOpen, onChange,
   * onLost }
   */
  followChanges: (serviceNames, handlers) => {
    const pipeline = Private.getPipeline(serviceNames);
    const options = { maxTimeMS: DBMgr.getMaxTimeMS() };
    return DbChangeStreamUtils.follow(Private.DB, pipeline, handlers, options);
  },
};

module.exports = { ...Public };
