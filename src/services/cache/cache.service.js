/**
 * Cache service: the last read objects of the services of this process, in its memory, so that an object read by its id
 * is not asked again from the database
 *
 * each process has its own cache, only for the services that run in it: a service reads its objects with getOne and
 * getAllByIDs, as with DbOpsUtils (the same parameters and the same answers); the database operations know nothing about
 * the cache
 *
 * - an object is cached when a service reads it, and leaves the cache when it changes: the next read caches it again
 * - two sources tell the changes, and the first one is used: the notification of the service, inside the request that
 *   changed the object, and the change stream of the database, which gives every change whoever made it (a request,
 *   another pod, a timer, an update of many objects)
 * - a read that started before a change, or on a secondary that does not have it yet, does not bring the older object
 *   back: the version of a changed object is remembered (createdTimestamp, modifiedCount), an older one is not cached
 * - a process with several pods: a change made by another pod is seen when the change stream brings it, a little later;
 *   meanwhile the older object may be given, as a secondary may give it. What decides a write is read on the primary,
 *   never here
 * - without the change stream (it is lost, or the database is not a replica set) nothing is cached: the services read in
 *   the database
 *
 * the examples are about jane, a student of the school A: her record is in the collection students_A with the id 'jane'
 */
const CacheUtils = require('../../core/utils/cache.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const ConfigSettings = require('../config.settings.js');
const CacheConstants = require('./cache.constants.js');
const CacheDatabase = require('./cache.database.js');

const Private = {
  // the change stream is open: the objects are cached and given only then
  IsOpen: false,

  // the objects of each service of this process: { students: <cache>, users: <cache>, ... } (CacheUtils)
  // the key 'A/jane' -> the value (the JSON of the object, or '' when only its version is known) and its info
  //   { databaseID, version: { createdTimestamp, modifiedCount }, hasObject }
  Caches: {},

  // the key of each cached object by the id of the database (_id), the id that the change stream gives:
  // { students: Map { '66f1...' -> 'A/jane' } }
  Keys: {},

  // the objects changed a short time ago, by the id of the database: '66f1...' -> its info { modifiedCount }
  // (a cache too: their number and their time are limited)
  Changed: null,

  /**
   * the key of an object: its school and its id, or only its id for the objects of all the schools
   * example: students, A, jane -> 'A/jane'; users, A, jane -> '/jane'
   */
  getKey: (serviceName, tenantID, objID) => {
    const isGlobal = CacheConstants.GlobalServices.includes(serviceName);
    return `${isGlobal ? '' : tenantID}/${objID}`;
  },

  /**
   * the service and the school of a collection
   * example: 'students_A' -> { serviceName: 'students', tenantID: 'A' }; 'users' -> { serviceName: 'users' }
   */
  getCollectionInfo: (collectionName) => {
    const [serviceName, ...rest] = collectionName.split('_');
    return { serviceName, tenantID: rest.join('_') };
  },

  /**
   * the version of an object: when it was created and its number of changes
   */
  getVersion: (obj) => {
    return { createdTimestamp: obj.createdTimestamp || '', modifiedCount: obj.modifiedCount || 0 };
  },

  /**
   * compare two versions of an object: 1 when the first one is newer, -1 when it is older, 0 when they are the same
   * an object with the same id that was created again is newer (another createdTimestamp)
   */
  compareVersions: (version, otherVersion) => {
    if (version.createdTimestamp !== otherVersion.createdTimestamp) {
      return version.createdTimestamp > otherVersion.createdTimestamp ? 1 : -1;
    }
    return Math.sign(version.modifiedCount - otherVersion.modifiedCount);
  },

  /**
   * new empty caches, one for each service with its own limit
   */
  createCaches: (serviceNames) => {
    const { ttl, size, sizes } = ConfigSettings.getCacheLimits();
    Private.Caches = {};
    Private.Keys = {};
    for (const serviceName of serviceNames) {
      const keys = new Map();
      const limits = { maxSize: sizes[serviceName] || size, ttl };
      Private.Keys[serviceName] = keys;
      Private.Caches[serviceName] = CacheUtils.create(limits, (key, info) => {
        // an object that leaves the cache: its id of the database too (when it is still the one of this key)
        if (keys.get(info.databaseID) === key) {
          keys.delete(info.databaseID);
        }
      });
    }
    Private.Changed = CacheUtils.create({
      maxSize: CacheConstants.ChangedSize,
      ttl: CacheConstants.ChangedExpiresIn,
    });
  },

  /**
   * if the objects of a service are cached here: it runs in this process, and the school is known (not needed for the
   * objects of all the schools)
   */
  isCached: (serviceName, _ctx) => {
    const isGlobal = CacheConstants.GlobalServices.includes(serviceName);
    return !!Private.Caches[serviceName] && (isGlobal || !!_ctx.tenantID);
  },

  /**
   * if a read is answered with the cache: its objects are cached here, the cache is open, and the read does not ask the
   * primary (a read that must see the writes just done is never answered by the cache)
   */
  isUsedFor: (config, _ctx, options) => {
    const isPrimaryRead = options?.readPreference === DbOpsUtils.Constants.ReadPrimary;
    return Private.IsOpen && !isPrimaryRead && Private.isCached(config.serviceName, _ctx);
  },

  /**
   * the cached object with this id, with the fields of a projection, or undefined
   */
  getObject: (serviceName, objID, projection, _ctx) => {
    const cache = Private.Caches[serviceName];
    const key = Private.getKey(serviceName, _ctx.tenantID, objID);

    // only its version is known: this read is not a use of it, so it does not stay longer
    if (!CacheUtils.getInfo(cache, key)?.hasObject) {
      return undefined;
    }

    const entry = CacheUtils.get(cache, key);
    const obj = JSON.parse(entry.value);
    return CommonUtils.applyProjection(obj, projection);
  },

  /**
   * set the entry of an object: its value and its info
   * returns false when it does not fit in the cache
   */
  setEntry: (serviceName, key, value, info) => {
    const isSet = CacheUtils.set(Private.Caches[serviceName], key, value, info);
    if (isSet && info.databaseID) {
      Private.Keys[serviceName].set(info.databaseID, key);
    }
    return isSet;
  },

  /**
   * cache an object read in the database with all its fields, unless a newer version of it is known
   * returns true when it was cached
   */
  cacheObject: (serviceName, obj, _ctx) => {
    // the change stream was lost during the read: its changes are not known
    if (!Private.IsOpen) {
      return false;
    }
    const cache = Private.Caches[serviceName];
    const key = Private.getKey(serviceName, _ctx.tenantID, obj.id);
    const databaseID = `${obj._id || ''}`;
    const version = Private.getVersion(obj);

    // it was changed or removed after it was read
    // example: jane was read with 3 changes, the change stream told meanwhile that she has 4
    const changed = CacheUtils.getInfo(Private.Changed, databaseID);
    if (changed && version.modifiedCount < changed.modifiedCount) {
      return false;
    }

    // the same object under another id (jane was invited again: her record got the id of her new user)
    const previousKey = Private.Keys[serviceName].get(databaseID); // undefined for an object without an id of the database
    if (previousKey && previousKey !== key) {
      const previousInfo = CacheUtils.getInfo(cache, previousKey);
      if (previousInfo && Private.compareVersions(version, previousInfo.version) < 0) {
        return false;
      }
      CacheUtils.delete(cache, previousKey);
    }

    // what is known of it: a newer version, or this one is cached already
    const info = CacheUtils.getInfo(cache, key);
    if (info) {
      const compared = Private.compareVersions(version, info.version);
      if (compared < 0 || (compared === 0 && info.hasObject)) {
        return false;
      }
    }

    // its fields, without the id of the database (which is never given)
    const fields = { ...obj };
    delete fields._id;
    const value = JSON.stringify(fields);
    return Private.setEntry(serviceName, key, value, { databaseID, version, hasObject: true });
  },

  /**
   * a newer version of an object is known, without its fields: the object cached before is not given anymore, and an
   * older one is not cached again
   * example: jane has 3 changes in the cache, the notification has 4: jane is read again in the database
   * returns true when it was newer than what is known
   */
  cacheVersion: (serviceName, key, version) => {
    const info = CacheUtils.getInfo(Private.Caches[serviceName], key);
    if (info && Private.compareVersions(version, info.version) <= 0) {
      return false;
    }

    // its id of the database, so the next changes of the stream find it (not the one of an object created again)
    const isSameObject = info?.version.createdTimestamp === version.createdTimestamp;
    const databaseID = isSameObject ? info.databaseID : '';
    Private.setEntry(serviceName, key, '', { databaseID, version, hasObject: false });
    return true;
  },

  /**
   * a notified object (any type of a notification: added, modified, removed, ...)
   * returns true when it changed what is known of the object
   */
  onNotifiedObject: (serviceName, type, obj, _ctx) => {
    const cache = Private.Caches[serviceName];
    const key = Private.getKey(serviceName, _ctx.tenantID, obj.id);

    // it got another id: nothing has the previous one anymore
    if (obj.previousID) {
      const previousKey = Private.getKey(serviceName, _ctx.tenantID, obj.previousID);
      CacheUtils.delete(cache, previousKey);
    }

    // without its version it can not be compared: the cached object may be older
    if (!obj.createdTimestamp || !obj.modifiedCount) {
      return CacheUtils.delete(cache, key);
    }

    const version = Private.getVersion(obj);
    if (type === NotificationsUtils.Constants.Notification.Removed) {
      version.modifiedCount = CacheConstants.RemovedCount;
    }
    return Private.cacheVersion(serviceName, key, version);
  },

  /**
   * a change of the change stream: the changed object is not in it, only its id of the database and its number of
   * changes
   * example: { operationType: 'update', ns: { coll: 'students_A' }, documentKey: { _id: '66f1...' },
   *   updateDescription: { updatedFields: { modifiedCount: 4 } } }
   */
  onChange: (change) => {
    const { serviceName, tenantID } = Private.getCollectionInfo(change.ns.coll);
    const cache = Private.Caches[serviceName];

    // the collection was dropped (a deleted school): all its objects
    if (change.operationType === 'drop') {
      const count = CacheUtils.deleteByPrefix(cache, `${tenantID}/`);
      console.log(`\nCache: ${change.ns.coll} was dropped, ${count} objects removed`);
      return;
    }

    // remembered for a while: a read that started before does not cache an older one. An object that was removed, or
    // changed without counting the change (its versions can not be compared), is not cached at all meanwhile
    // example: a patch of jane (DbOpsUtils.patch) writes her fields, then counts: she can be cached again after the
    // second write, which comes just after the first one; a change by hand may never count
    const databaseID = `${change.documentKey._id}`;
    const changedCount = change.updateDescription?.updatedFields?.modifiedCount;
    const modifiedCount = changedCount || CacheConstants.RemovedCount;
    CacheUtils.set(Private.Changed, databaseID, '', { modifiedCount });

    // the cached object, when there is one: only its version stays (the object with this change may be cached already),
    // and nothing of an object that was removed or changed by hand
    const key = Private.Keys[serviceName].get(databaseID);
    const info = key && CacheUtils.getInfo(cache, key);
    if (!info) {
      return;
    }
    const isOlder = changedCount
      ? Private.cacheVersion(serviceName, key, { ...info.version, modifiedCount })
      : CacheUtils.delete(cache, key);
    console.log(
      `\nCache: change stream ${change.ns.coll} ${change.operationType} ${key}: ` +
        `${isOlder ? 'the cached object is not given anymore' : 'already known'}`
    );
  },

  /**
   * the change stream is open: every change is known from now on
   */
  onOpen: () => {
    Private.IsOpen = true;
    console.log('\nCache: open');
  },

  /**
   * the change stream is lost: the changes are not known anymore, so nothing is cached until it is open again
   */
  onLost: () => {
    Private.IsOpen = false;
    Private.createCaches(Object.keys(Private.Caches));
    console.log('\nCache: closed and emptied, the objects are read in the database');
  },
};

const Public = {
  /**
   * init: the caches of the services of this process, empty, and closed until the change stream is open (in the
   * background: the process starts without it)
   * serviceNames: the services of this process; the ones whose objects are not cached (users-auth, events) are left out
   * example: ['classes', 'locations'] in the process classes-locations of the clusters
   */
  init: async (serviceNames) => {
    const { GlobalServices, SchoolServices } = CacheConstants;
    const cachedNames = [...GlobalServices, ...SchoolServices].filter((name) => serviceNames.includes(name));
    Private.IsOpen = false;
    Private.createCaches(cachedNames);
    if (!cachedNames.length) {
      return;
    }

    const handlers = { onOpen: Private.onOpen, onChange: Private.onChange, onLost: Private.onLost };
    CacheDatabase.followChanges(cachedNames, handlers);
  },

  /**
   * get one object of a service, from the cache or from its database (as DbOpsUtils.getOne)
   * config: { serviceName, collection, maxTimeMS } the config of the service that reads its object
   * options: { readPreference? } the options of the read; on the primary only the database is read
   * returns { status, value } or { status, error }
   */
  getOne: async (config, objID, projection, _ctx, options = null) => {
    if (!Private.isUsedFor(config, _ctx, options)) {
      return await DbOpsUtils.getOne(config, objID, projection, _ctx, options);
    }

    const time = CommonUtils.getStartTime();
    const cachedObj = Private.getObject(config.serviceName, objID, projection, _ctx);
    if (cachedObj) {
      console.log(`\nCache: ${config.serviceName} has ${objID}`);
      return { status: 200, value: cachedObj, time: CommonUtils.getDuration(time) };
    }

    // not cached: read with all its fields, for the next reads (each one with its own projection)
    const r = await DbOpsUtils.getOne(config, objID, {} /*all the fields*/, _ctx, options);
    if (r.error) {
      return r;
    }
    Private.cacheObject(config.serviceName, r.value, _ctx);
    return { ...r, value: CommonUtils.applyProjection(r.value, projection) };
  },

  /**
   * get the objects of a service with these ids: the cached ones from the cache, and only the others from its database
   * (as DbOpsUtils.getAllByIDs: in any order)
   * config, options: see getOne
   * example: ids jane, john, mary; jane is cached -> one read of the database, for john and mary
   * returns { status, value: [ objects ] } or { status, error }
   */
  getAllByIDs: async (config, ids, projection, _ctx, options = null) => {
    if (!Private.isUsedFor(config, _ctx, options)) {
      return await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, options);
    }

    // the cached ones
    const time = CommonUtils.getStartTime();
    const objects = [];
    const missingIDs = [];
    for (const id of new Set(ids)) {
      const cachedObj = Private.getObject(config.serviceName, id, projection, _ctx);
      if (cachedObj) {
        objects.push(cachedObj);
      } else {
        missingIDs.push(id);
      }
    }
    console.log(`\nCache: ${config.serviceName} has ${objects.length} objects, ${missingIDs.length} are not cached`);
    if (!missingIDs.length) {
      return { status: 200, value: objects, time: CommonUtils.getDuration(time) };
    }

    // the others: read with all their fields, for the next reads
    const r = await DbOpsUtils.getAllByIDs(config, missingIDs, {} /*all the fields*/, _ctx, options);
    if (r.error) {
      return r;
    }
    for (const obj of r.value) {
      Private.cacheObject(config.serviceName, obj, _ctx);
      objects.push(CommonUtils.applyProjection(obj, projection));
    }
    return { status: 200, value: objects, time: CommonUtils.getDuration(time) };
  },

  /**
   * notification of a service whose objects are cached: the versions of its changed objects
   * notification: { serviceName, added: [ { id, createdTimestamp, modifiedCount } ], removed, modified }
   * returns { status, value: true when it changed what is known }
   */
  notification: async (notification, _ctx) => {
    const { serviceName, ...objectsByType } = notification;
    if (!Private.isCached(serviceName, _ctx)) {
      return { status: 200, value: false };
    }

    // the version of each object
    let isChanged = false;
    for (const [type, objects] of Object.entries(objectsByType)) {
      for (const obj of objects) {
        const isNewer = Private.onNotifiedObject(serviceName, type, obj, _ctx);
        isChanged ||= isNewer;
        console.log(
          `\nCache: notification ${serviceName} ${type} ${obj.id} (${obj.modifiedCount} changes): ` +
            `${isNewer ? 'the cached object is not given anymore' : 'already known'}`
        );
      }
    }
    return { status: 200, value: isChanged };
  },
};

module.exports = { ...Public, Constants: CacheConstants };
