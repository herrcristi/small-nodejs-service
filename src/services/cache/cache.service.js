/**
 * Cache service: the last read objects of the services, in the memory of this process, so that an object read by its id
 * is not asked again from the database
 *
 * - what it has comes from a read of a service (put) and from the change stream of the database, which gives every
 *   changed object, whoever changed it: a request, another pod, a timer, an update of many objects
 * - a notification of a service comes first most of the time, but it has only the fields that the other services
 *   reference: it tells that there is a newer version, and the object cached before is not given anymore
 * - the first of the two is used, the second one changes nothing: a version is cached only when it is newer than the
 *   one known (createdTimestamp, modifiedCount), so a late notification or a late read does not bring an older object back
 * - without the change stream (it is lost, or the database is not a replica set) nothing is cached: the services read
 *   in the database, as without a cache
 *
 * the examples are about jane, a student of the school A: her record is in the collection students_A with the id 'jane'
 */
const Joi = require('joi');

const CacheUtils = require('../../core/utils/cache.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const ConfigSettings = require('../config.settings.js');
const CacheConstants = require('./cache.constants.js');
const CacheDatabase = require('./cache.database.js');

/**
 * validation
 */
const ServiceNames = [...CacheConstants.GlobalServices, ...CacheConstants.SchoolServices];

const Validators = {
  ServiceName: Joi.string()
    .valid(...ServiceNames)
    .required(),

  // the objects to get
  Read: Joi.object().keys({
    ids: Joi.array().items(Joi.string().min(1)).required(),
    projection: Joi.object().allow(null),
  }),

  // the objects to cache, with all their fields
  Put: Joi.object().keys({
    objects: Joi.array()
      .items(
        Joi.object()
          .keys({ id: Joi.string().min(1).required() })
          .unknown(true)
      )
      .required(),
  }),
};

const Private = {
  // the change stream is open: the objects are cached and given only then
  IsOpen: false,

  // the objects of each service: { students: <cache>, users: <cache>, ... } (CacheUtils)
  // the key 'A/jane' -> the value (the JSON of the object, or '' when only its version is known) and its info
  //   { databaseID, version: { createdTimestamp, modifiedCount } }
  Caches: {},

  // the key of each cached object by the id of the database (_id), the only id that the change stream gives for a
  // removed object: { students: Map { '66f1...' -> 'A/jane' } }
  Keys: {},

  // the ids of the database of the objects removed a short time ago (a cache too: their number and their time are limited)
  RemovedIDs: null,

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
  createCaches: () => {
    const { ttl, size, sizes } = ConfigSettings.getCacheLimits();
    for (const serviceName of ServiceNames) {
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
    Private.RemovedIDs = CacheUtils.create({
      maxSize: CacheConstants.RemovedSize,
      ttl: CacheConstants.RemovedExpiresIn,
    });
  },

  /**
   * cache an object with all its fields, when it is newer than what is known of it
   * isFromStream: an object of the change stream, the last one of the database: it is cached also when it has the
   *   version of the cached one (a change made by hand in the database does not count its changes)
   * returns true when it was cached
   */
  cacheObject: (serviceName, tenantID, obj, isFromStream) => {
    const cache = Private.Caches[serviceName];
    const keys = Private.Keys[serviceName];
    const key = Private.getKey(serviceName, tenantID, obj.id);
    const databaseID = `${obj._id || ''}`;
    const version = Private.getVersion(obj);

    // it was removed after it was read
    if (CacheUtils.getInfo(Private.RemovedIDs, databaseID)) {
      return false;
    }

    // the same object under another id (jane was invited again: her record got the id of her new user)
    const previousKey = keys.get(databaseID); // undefined for an object without an id of the database
    if (previousKey && previousKey !== key) {
      const previousInfo = CacheUtils.getInfo(cache, previousKey);
      if (previousInfo && Private.compareVersions(version, previousInfo.version) <= 0) {
        return false;
      }
      CacheUtils.delete(cache, previousKey);
    }

    // what is known of it: a newer version, or this one is cached already
    const info = CacheUtils.getInfo(cache, key);
    if (info) {
      const compared = Private.compareVersions(version, info.version);
      const isSameCached = compared === 0 && info.hasObject && !isFromStream;
      if (compared < 0 || isSameCached) {
        return false;
      }
    }

    // its fields, without the id of the database (which is never given)
    const fields = { ...obj };
    delete fields._id;
    const value = JSON.stringify(fields);
    const isCached = CacheUtils.set(cache, key, value, { databaseID, version, hasObject: true });
    if (isCached && databaseID) {
      keys.set(databaseID, key);
    }
    return isCached;
  },

  /**
   * a newer version of an object is known, without its fields: the object cached before is not given anymore, and an
   * older one is not cached again
   * example: jane has 3 changes in the cache, the notification has 4: jane is read again in the database
   * returns true when it was newer than what is known
   */
  cacheVersion: (serviceName, key, version) => {
    const cache = Private.Caches[serviceName];
    const info = CacheUtils.getInfo(cache, key);
    if (info && Private.compareVersions(version, info.version) <= 0) {
      return false;
    }
    CacheUtils.set(cache, key, '', { databaseID: '', version, hasObject: false });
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
   * an object removed from the database: only its id of the database is known
   */
  onRemovedObject: (serviceName, databaseID) => {
    CacheUtils.set(Private.RemovedIDs, databaseID, '', { databaseID });
    const key = Private.Keys[serviceName].get(databaseID);
    if (!key) {
      return;
    }
    const info = CacheUtils.getInfo(Private.Caches[serviceName], key);
    if (info) {
      Private.cacheVersion(serviceName, key, { ...info.version, modifiedCount: CacheConstants.RemovedCount });
    }
  },

  /**
   * a change of the change stream
   * example: { operationType: 'update', ns: { coll: 'students_A' }, documentKey: { _id }, fullDocument: { id: 'jane' } }
   */
  onChange: (change) => {
    const { serviceName, tenantID } = Private.getCollectionInfo(change.ns.coll);
    const databaseID = `${change.documentKey?._id || ''}`;

    // the collection was dropped (a deleted school): all its objects
    if (change.operationType === 'drop') {
      const count = CacheUtils.deleteByPrefix(Private.Caches[serviceName], `${tenantID}/`);
      console.log(`\nCache: ${change.ns.coll} was dropped, ${count} objects removed`);
      return;
    }

    if (change.operationType === 'delete') {
      Private.onRemovedObject(serviceName, databaseID);
      console.log(`\nCache: change stream ${change.ns.coll} delete ${databaseID}`);
      return;
    }

    // removed since its change: its delete is one of the next changes
    if (!change.fullDocument) {
      return;
    }
    const isCached = Private.cacheObject(serviceName, tenantID, change.fullDocument, true /*isFromStream*/);
    console.log(
      `\nCache: change stream ${change.ns.coll} ${change.operationType} ${change.fullDocument.id} ` +
        `(${change.fullDocument.modifiedCount} changes): ${isCached ? 'cached' : 'a newer one is known'}`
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
    Private.createCaches();
    console.log('\nCache: closed and emptied, the objects are read in the database');
  },

  /**
   * the error of a call for the objects of a school without a school
   */
  errorNoTenant: () => {
    const msg = 'Missing tenant';
    return { status: 400, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * check a call: its service, its school (for the objects of a school) and its values
   * returns { status, value } or { status, error }
   */
  validate: (serviceName, validator, objInfo, _ctx) => {
    const vName = Validators.ServiceName.validate(serviceName);
    if (vName.error) {
      return CommonUtils.getSchemaValidationError(vName, { serviceName }, _ctx);
    }
    if (CacheConstants.SchoolServices.includes(serviceName) && !_ctx.tenantID) {
      return Private.errorNoTenant();
    }
    const v = validator.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    return { status: 200, value: v.value };
  },
};

const Public = {
  /**
   * init: the caches are empty, and closed until the change stream is open (in the background: the service starts
   * without it)
   */
  init: async () => {
    Private.IsOpen = false;
    Private.createCaches();

    const handlers = { onOpen: Private.onOpen, onChange: Private.onChange, onLost: Private.onLost };
    CacheDatabase.followChanges(handlers);
  },

  /**
   * get the cached objects with these ids
   * objInfo: { ids, projection } projection: as for a read of the database (none: all the fields)
   * example: students, { ids: ['jane', 'john'], projection: { id: 1 } } -> { isOpen: true, objects: [{ id: 'jane' }] }
   *   (john is not cached)
   * returns { status, value: { isOpen, objects } } or { status, error }; isOpen: false when nothing is cached now
   */
  getAllByIDs: async (serviceName, objInfo, _ctx) => {
    const v = Private.validate(serviceName, Validators.Read, objInfo, _ctx);
    if (v.error) {
      return v;
    }
    if (!Private.IsOpen) {
      return { status: 200, value: { isOpen: false, objects: [] } };
    }

    const { ids, projection } = v.value;
    const objects = [];
    for (const id of new Set(ids)) {
      const key = Private.getKey(serviceName, _ctx.tenantID, id);
      const entry = CacheUtils.get(Private.Caches[serviceName], key);
      if (entry?.value) {
        const obj = JSON.parse(entry.value);
        const projectedObj = CommonUtils.applyProjection(obj, projection);
        objects.push(projectedObj);
      }
    }
    console.log(`\nCache: ${serviceName} has ${objects.length} of ${ids.length} asked objects`);
    return { status: 200, value: { isOpen: true, objects } };
  },

  /**
   * cache the objects that a service has read in its database, with all their fields; an older version than the one
   * known is not cached
   * objInfo: { objects: [ { _id, id, ... } ] }
   * returns { status, value: how many were cached } or { status, error }
   */
  put: async (serviceName, objInfo, _ctx) => {
    const v = Private.validate(serviceName, Validators.Put, objInfo, _ctx);
    if (v.error) {
      return v;
    }
    if (!Private.IsOpen) {
      return { status: 200, value: 0 };
    }

    const cachedObjects = v.value.objects.filter((obj) => Private.cacheObject(serviceName, _ctx.tenantID, obj, false));
    const { count, size } = CacheUtils.getUsage(Private.Caches[serviceName]);
    console.log(
      `\nCache: ${serviceName} cached ${cachedObjects.length} objects, now ${count} objects of ${size} bytes`
    );
    return { status: 200, value: cachedObjects.length };
  },

  /**
   * notification of a service whose objects are cached
   * notification: { serviceName, added: [ { id, createdTimestamp, modifiedCount } ], removed, modified }
   * returns { status, value: true when it changed what is known } or { status, error }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    const { serviceName, ...objectsByType } = v.value;
    const vService = Private.validate(serviceName, Joi.any(), undefined, _ctx);
    if (vService.error) {
      return vService;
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

module.exports = { ...Public, Validators, Constants: CacheConstants };
