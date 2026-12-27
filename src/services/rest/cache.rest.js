/**
 * Cache service: the reads by id of the services, from the cache when it has the object, otherwise from their database
 *
 * a service reads its objects with getOne and getAllByIDs, as with DbOpsUtils (the same parameters and the same answers):
 * the database operations know nothing about the cache, and without the cache (it does not answer, or it is closed) the
 * same read is done in the database
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const CacheConstants = require('../cache/cache.constants.js');

const Private = {
  // the time of the last call that failed: the cache is not asked again for a while (PauseAfterFailure)
  FailedAt: undefined,

  /**
   * if the cache did not answer a short time ago
   */
  isPaused: () => {
    if (Private.FailedAt === undefined) {
      return false;
    }
    return performance.now() - Private.FailedAt < CacheConstants.PauseAfterFailure;
  },

  /**
   * a call to the cache, tried once and with a short time limit: the caller goes on without it
   * returns { status, value } or { status, error }
   */
  call: async (config, _ctx) => {
    if (Private.isPaused()) {
      const msg = 'The cache did not answer a short time ago';
      return { status: 503, error: { message: msg, error: new Error(msg) } };
    }

    const r = await RestCommsUtils.call(
      {
        ...config,
        serviceName: CacheConstants.ServiceNameInternal,
        attempts: 1,
        timeout: CacheConstants.CallTimeout,
      },
      _ctx
    );
    if (r.error) {
      console.log(`\nCache: the call ${config.path} failed: ${r.status} ${r.error.message}`);
      if (r.status >= 500) {
        Private.FailedAt = performance.now();
      }
    }
    return r;
  },

  /**
   * the objects with these ids that the cache has
   * returns { isOpen, objects }; isOpen: false when the cache can not be used now
   */
  getFromCache: async (serviceName, ids, projection, _ctx) => {
    const objInfo = { ids, projection };
    const config = {
      method: 'POST',
      path: `/${serviceName}/read`,
      body: objInfo,
      localCall: { fn: 'getAllByIDs', params: { serviceName, objInfo } },
    };
    const r = await Private.call(config, _ctx);
    return r.error ? { isOpen: false, objects: [] } : r.value;
  },

  /**
   * give the cache the objects read in the database (with all their fields); a failure is logged: they are read again in
   * the database the next time
   */
  putInCache: async (serviceName, objects, _ctx) => {
    for (const chunk of CommonUtils.getChunks(objects, CacheConstants.ChunkSize)) {
      const objInfo = { objects: chunk };
      const config = {
        method: 'PUT',
        path: `/${serviceName}`,
        body: objInfo,
        localCall: { fn: 'put', params: { serviceName, objInfo } },
      };
      const r = await Private.call(config, _ctx);
      if (r.error) {
        return;
      }
    }
  },

  /**
   * a read that must see the writes just done (the options { readPreference: DbOpsUtils.Constants.ReadPrimary }): it is
   * never answered by the cache
   */
  isPrimaryRead: (options) => {
    return options?.readPreference === DbOpsUtils.Constants.ReadPrimary;
  },
};

const Public = {
  /**
   * get one object of a service, from the cache or from its database (as DbOpsUtils.getOne)
   * config: { serviceName, collection, maxTimeMS } the config of the service that reads its object
   * options: { readPreference? } the options of the read; on the primary only the database is read
   * returns { status, value } or { status, error }
   */
  getOne: async (config, objID, projection, _ctx, options = null) => {
    if (Private.isPrimaryRead(options)) {
      return await DbOpsUtils.getOne(config, objID, projection, _ctx, options);
    }

    const time = CommonUtils.getStartTime();
    const { isOpen, objects } = await Private.getFromCache(config.serviceName, [objID], projection, _ctx);
    if (!isOpen) {
      return await DbOpsUtils.getOne(config, objID, projection, _ctx, options);
    }
    if (objects.length) {
      return { status: 200, value: objects[0], time: CommonUtils.getDuration(time) };
    }

    // not cached: read with all its fields, for the next reads (each one with its own projection)
    const r = await DbOpsUtils.getOne(config, objID, {} /*all the fields*/, _ctx, options);
    if (r.error) {
      return r;
    }
    await Private.putInCache(config.serviceName, [r.value], _ctx);
    const value = CommonUtils.applyProjection(r.value, projection);
    return { ...r, value };
  },

  /**
   * get the objects of a service with these ids, from the cache, and the others from its database (as
   * DbOpsUtils.getAllByIDs: in any order)
   * config, options: see getOne
   * returns { status, value: [ objects ] } or { status, error }
   */
  getAllByIDs: async (config, ids, projection, _ctx, options = null) => {
    if (Private.isPrimaryRead(options)) {
      return await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, options);
    }

    // the ids are needed to know the ones that are missing
    // example: ids jane, john; projection { name: 1 } -> the cache answers [{ id: 'jane', name: 'Jane' }]
    const time = CommonUtils.getStartTime();
    const { isOpen, objects } = await Private.getFromCache(config.serviceName, ids, {} /*all the fields*/, _ctx);
    if (!isOpen) {
      return await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, options);
    }
    const cachedIDs = new Set(objects.map((obj) => obj.id));
    const missingIDs = ids.filter((id) => !cachedIDs.has(id));

    // the others: read with all their fields, for the next reads
    let readObjects = [];
    if (missingIDs.length) {
      const r = await DbOpsUtils.getAllByIDs(config, missingIDs, {} /*all the fields*/, _ctx, options);
      if (r.error) {
        return r;
      }
      readObjects = r.value;
      await Private.putInCache(config.serviceName, readObjects, _ctx);
    }

    const value = [...objects, ...readObjects].map((obj) => CommonUtils.applyProjection(obj, projection));
    return { status: 200, value, time: CommonUtils.getDuration(time) };
  },

  /**
   * notification of a service (is internal): the versions of its changed objects; when the cache does not answer it is
   * not sent again, the change stream brings the change
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    if (Private.isPaused()) {
      return { status: 200, value: false };
    }
    const config = {
      method: 'POST',
      path: '/notifications',
      body: notification,
      localCall: { fn: 'notification', params: { notification } },
    };
    return await Private.call(config, _ctx);
  },
};

module.exports = { ...Public, Constants: CacheConstants };
