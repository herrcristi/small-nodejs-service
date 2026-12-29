/**
 * Cache service: the last read sessions and users, in the memory of this process, so that the authorization of a request
 * does not ask them again from the database
 *
 * each process has its own cache: the one that runs users-auth caches the sessions, the one that runs users caches the
 * users; they are read with getOne, as with DbOpsUtils (the same parameters and the same answers); the database
 * operations know nothing about the cache
 *
 * - an object is cached when it is read, and leaves the cache when it changes: the next read caches it again
 * - two sources give the changes, and the first one is used: the notification of the service, inside the request that
 *   changed the object, and the change stream of the database, which gives every change whoever made it (a request,
 *   another pod, a timer, an update of many objects)
 * - a read that started before a change, or on a secondary that does not have it yet, does not bring the older object
 *   back: the version of a changed object is remembered (createdTimestamp, modifiedCount); an older one is not cached and
 *   not given, the object is read again on the primary
 * - a process with several pods: a change made by another pod is seen when the change stream brings it, a little later;
 *   meanwhile the older object may be given, as a secondary may give it. What decides a write is read on the primary,
 *   never here
 * - without the change stream (it is disconnected, or the database is not a replica set) nothing is cached: the whole
 *   cache is emptied, and the objects are read in the database
 *
 * the examples are about jane, a user: her record is in the collection users with the id 'jane'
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

  // the cached objects of each collection: { users: <cache>, 'users-auth-sessions': <cache> } (CacheUtils)
  // the id 'jane' -> the value (the JSON of the object, or '' when only its version is known) and its info
  //   { databaseID, version: { createdTimestamp, modifiedCount }, hasObject }
  Caches: {},

  // the id of each cached object by the id of the database (_id), the id that the change stream gives:
  // { users: Map { '66f1...' -> 'jane' } }
  IDs: {},

  // the objects changed a short time ago, by the id of the database: '66f1...' -> its info { modifiedCount }
  // (a cache too: their number and their time are limited)
  Changed: null,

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
   * new empty caches, one for each collection with its own limit
   */
  createCaches: (collectionNames) => {
    const { ttl, size, sizes } = ConfigSettings.getCacheLimits();
    Private.Caches = {};
    Private.IDs = {};
    for (const collectionName of collectionNames) {
      const ids = new Map();
      const limits = { maxSize: sizes[collectionName] || size, ttl };
      Private.IDs[collectionName] = ids;
      Private.Caches[collectionName] = CacheUtils.create(limits, (id, info) => {
        // an object that leaves the cache: its id of the database too (when it is still the one of this object)
        if (ids.get(info.databaseID) === id) {
          ids.delete(info.databaseID);
        }
      });
    }

    Private.Changed = CacheUtils.create({
      maxSize: CacheConstants.ChangedSize,
      ttl: CacheConstants.ChangedExpiresIn,
    });
  },

  /**
   * if a read is answered with the cache: its objects are cached in this process, the cache is open, and the read does
   * not ask the primary (a read that must see the writes just done is never answered by the cache)
   */
  isUsedFor: (config, options) => {
    const isPrimaryRead = options?.readPreference === DbOpsUtils.Constants.ReadPrimary;
    return Private.IsOpen && !isPrimaryRead && !!Private.Caches[config.serviceName];
  },

  /**
   * the cached object with this id, with the fields of a projection, or undefined
   */
  getObject: (collectionName, id, projection) => {
    const cache = Private.Caches[collectionName];

    // only its version is known: this read is not a use of it, so it does not stay longer
    if (!CacheUtils.getInfo(cache, id)?.hasObject) {
      return undefined;
    }

    const entry = CacheUtils.get(cache, id);
    const obj = JSON.parse(entry.value);
    return CommonUtils.applyProjection(obj, projection);
  },

  /**
   * set the entry of an object: its value and its info
   * returns false when it does not fit in the cache
   */
  setEntry: (collectionName, id, value, info) => {
    const isSet = CacheUtils.set(Private.Caches[collectionName], id, value, info);
    if (isSet && info.databaseID) {
      Private.IDs[collectionName].set(info.databaseID, id);
    }

    return isSet;
  },

  /**
   * if an object read in the database is older than what is known of it: it was changed or removed after it was read, or
   * it was read on a secondary that does not have the change yet
   * example: jane was read with 3 changes, the notification or the change stream brought that she has 4
   */
  isOutdated: (collectionName, obj) => {
    // the change stream was lost during the read: its changes are not known
    if (!Private.IsOpen) {
      return false;
    }

    const version = Private.getVersion(obj);

    // the changes of the change stream, by the id of the database
    const changed = CacheUtils.getInfo(Private.Changed, `${obj._id || ''}`);
    if (changed && version.modifiedCount < changed.modifiedCount) {
      return true;
    }

    // the version that is known by its id
    const info = CacheUtils.getInfo(Private.Caches[collectionName], obj.id);
    return !!info && Private.compareVersions(version, info.version) < 0;
  },

  /**
   * cache an object read in the database with all its fields, unless a newer version of it is known
   * returns true when it was cached
   */
  cacheObject: (collectionName, obj) => {
    // the change stream was lost during the read: its changes are not known
    if (!Private.IsOpen) {
      return false;
    }

    if (Private.isOutdated(collectionName, obj)) {
      return false;
    }

    const databaseID = `${obj._id || ''}`;
    const version = Private.getVersion(obj);

    // this version is cached already
    const info = CacheUtils.getInfo(Private.Caches[collectionName], obj.id);
    if (info?.hasObject && Private.compareVersions(version, info.version) === 0) {
      return false;
    }

    // its fields, without the id of the database (which is never given)
    const fields = { ...obj };
    delete fields._id;
    const value = JSON.stringify(fields);

    return Private.setEntry(collectionName, obj.id, value, { databaseID, version, hasObject: true });
  },

  /**
   * a newer version of an object is known, without its fields: the object cached before is not given anymore, and an
   * older one is not cached again
   * example: jane has 3 changes in the cache, the notification has 4: jane is read again in the database
   * returns true when it was newer than what is known
   */
  cacheVersion: (collectionName, id, version) => {
    const info = CacheUtils.getInfo(Private.Caches[collectionName], id);
    if (info && Private.compareVersions(version, info.version) <= 0) {
      return false;
    }

    // its id of the database, so the next changes of the stream find it (not the one of an object created again)
    const isSameObject = info?.version.createdTimestamp === version.createdTimestamp;
    const databaseID = isSameObject ? info.databaseID : '';
    Private.setEntry(collectionName, id, '', { databaseID, version, hasObject: false });

    return true;
  },

  /**
   * a notified object (any type of a notification: added, modified, removed, ...)
   * returns true when it changed what is known of the object
   */
  onNotifiedObject: (collectionName, type, obj) => {
    // without its version it can not be compared: the cached object may be older
    if (!obj.createdTimestamp || !obj.modifiedCount) {
      return CacheUtils.delete(Private.Caches[collectionName], obj.id);
    }

    const version = Private.getVersion(obj);
    if (type === NotificationsUtils.Constants.Notification.Removed) {
      version.modifiedCount = CacheConstants.RemovedCount;
    }

    return Private.cacheVersion(collectionName, obj.id, version);
  },

  /**
   * a change of the change stream: the changed object is not in it, only its id of the database and its number of
   * changes
   * example: { operationType: 'update', ns: { coll: 'users' }, documentKey: { _id: '66f1...' },
   *   updateDescription: { updatedFields: { modifiedCount: 4 } } }
   */
  onChange: (change) => {
    const collectionName = change.ns.coll;
    const cache = Private.Caches[collectionName];

    // the collection was dropped by hand (all the sessions ended at once): all its objects
    if (change.operationType === 'drop') {
      CacheUtils.deleteAll(cache);
      console.log(`\nCache: ${collectionName} was dropped, all its objects are removed`);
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
    const id = Private.IDs[collectionName].get(databaseID);
    const info = id && CacheUtils.getInfo(cache, id);
    if (!info) {
      return;
    }

    const isOlder = changedCount
      ? Private.cacheVersion(collectionName, id, { ...info.version, modifiedCount })
      : CacheUtils.delete(cache, id);
    console.log(
      `\nCache: change stream ${collectionName} ${change.operationType} ${id}: ` +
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
   * init: the caches of this process, empty, and closed until the change stream is open (in the background: the process
   * starts without it)
   * serviceNames: the services of this process; the ones without cached objects are left out
   * example: ['schools', 'users-auth', 'users'] -> the sessions and the users; ['classes', 'locations'] -> nothing
   */
  init: async (serviceNames) => {
    const { Collections } = CacheConstants;
    const collectionNames = serviceNames.filter((name) => Collections[name]).map((name) => Collections[name]);
    Private.IsOpen = false;
    Private.createCaches(collectionNames);
    if (!collectionNames.length) {
      return;
    }

    const handlers = { onOpen: Private.onOpen, onChange: Private.onChange, onLost: Private.onLost };
    CacheDatabase.followChanges(collectionNames, handlers);
  },

  /**
   * get one object, from the cache or from the database (as DbOpsUtils.getOne); never one older than the version that is
   * known in this process
   * config: { serviceName, collection, maxTimeMS } the config of the service that reads its object (its serviceName is the
   *   name of its collection: 'users', 'users-auth-sessions')
   * options: { readPreference? } the options of the read; on the primary only the database is read
   * returns { status, value } or { status, error }
   */
  getOne: async (config, objID, projection, _ctx, options = null) => {
    if (!Private.isUsedFor(config, options)) {
      return await DbOpsUtils.getOne(config, objID, projection, _ctx, options);
    }

    const time = CommonUtils.getStartTime();
    const cachedObj = Private.getObject(config.serviceName, objID, projection);
    if (cachedObj) {
      console.log(`\nCache: ${config.serviceName} has ${objID}`);
      return { status: 200, value: cachedObj, time: CommonUtils.getDuration(time) };
    }

    // not cached: read with all its fields, for the next reads (each one with its own projection)
    const allFields = {};
    let r = await DbOpsUtils.getOne(config, objID, allFields, _ctx, options);

    // older than what is known (a secondary that is late): read again on the primary. Only a read just after a change
    // costs this one more
    // example: jane logged out, a secondary still has her session: 404 on the primary
    if (!r.error && Private.isOutdated(config.serviceName, r.value)) {
      console.log(`\nCache: ${config.serviceName} ${objID} is outdated, read again on the primary`);
      const primary = { ...options, readPreference: DbOpsUtils.Constants.ReadPrimary };
      r = await DbOpsUtils.getOne(config, objID, allFields, _ctx, primary);
    }
    if (r.error) {
      return r;
    }
    Private.cacheObject(config.serviceName, r.value);
    return { ...r, value: CommonUtils.applyProjection(r.value, projection) };
  },

  /**
   * notification of the users or of the sessions that this process just changed: their versions
   * notification: { serviceName, added: [ { id, createdTimestamp, modifiedCount } ], removed, modified }
   * returns { status, value: true when it changed what is known }
   */
  notification: async (notification, _ctx) => {
    const { serviceName, ...objectsByType } = notification;
    if (!Private.Caches[serviceName]) {
      return { status: 200, value: false };
    }

    // the version of each object
    let isChanged = false;
    for (const [type, objects] of Object.entries(objectsByType)) {
      for (const obj of objects) {
        const isNewer = Private.onNotifiedObject(serviceName, type, obj);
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
