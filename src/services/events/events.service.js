/**
 * Events service
 */

const Joi = require('joi');

const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils');
const TranslationsUtils = require('../../core/utils/translations.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const ConfigSettings = require('../config.settings.js');

const EventsRest = require('../rest/events.rest.js');
const EventsConstants = require('./events.constants.js');
const EventsDatabase = require('./events.database.js');

/**
 * validation
 */
const Schema = {
  Event: Joi.object().keys({
    severity: Joi.string().valid(...Object.values(EventsConstants.Severity)),
    messageID: Joi.string().min(1).max(128),
    target: Joi.object().keys({
      id: Joi.string().min(1).max(64).required(),
      name: Joi.string().min(1).max(128).required(),
      type: Joi.string().min(1).max(64).required(),
    }),
    args: Joi.array().items(Joi.string().min(1).max(16384)),
    user: Joi.object().keys({
      id: Joi.string().min(1).max(64).required(),
      username: Joi.string().min(1).max(128).required(),
    }),
  }),
};

const Validators = {
  Get: {
    filter: [
      'id',
      'createdTimestamp',
      'name',
      'severity',
      'messageID',
      'message',
      'target.id',
      'target.name',
      'target.type',
      'user.id',
      'user.username',
    ], // some have index
    sort: { createdTimestamp: -1 },
  },

  Post: Schema.Event.fork(['severity', 'messageID', 'target', 'user'], (x) => x.required() /*make required */).keys({
    type: Joi.string().valid(EventsConstants.Type),
    name: Joi.string(),
  }),
};

const Private = {
  Action: BaseServiceUtils.Constants.Action,
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: EventsConstants.ServiceName,
      collection: await EventsDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: [],
      notifications: {
        /* for sync+async */
        projection: { id: 1, severity: 1, messageID: 1, name: 1, target: 1, args: 1, user: 1, type: 1 },
      },
    };
    return config;
  },

  /**
   * the portal school is the tenant of the request (only portal admins can select it)
   */
  isPortalTenant: (_ctx) => {
    const portalSchoolID = process.env.SMALL_API_PORTAL_SCHOOL_ID;
    return !!portalSchoolID && _ctx.tenantID === portalSchoolID;
  },

  /**
   * error for the routes of the portal admins called on another school
   */
  portalRequired: () => {
    const msg = 'Portal school access required';
    return { status: 403, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * the details of an event by name, for its message: the event arguments are JSON objects, so
   * { school, reason, set: { status } } gives {school}, {reason} and {set.status}; only text, numbers and booleans
   * are kept (not lists)
   */
  getNamedArgs: (args) => {
    const named = {};
    const add = (value, path, depth) => {
      if (['string', 'number', 'boolean'].includes(typeof value)) {
        named[path] = value;
        return;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) {
        return;
      }
      for (const key of Object.keys(value)) {
        const keyPath = path ? `${path}.${key}` : key;
        add(value[key], keyPath, depth + 1);
      }
    };

    for (const arg of args || []) {
      let value;
      try {
        value = JSON.parse(arg);
      } catch (e) {
        continue; // not a JSON text: no named arguments
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        add(value, '', 0);
      }
    }
    return named;
  },

  /**
   * the context of the global events: no tenant (the events that do not belong to a school, like the logins and the
   * password resets, are in the global collection)
   */
  getGlobalCtx: (_ctx) => {
    return { ..._ctx, tenantID: undefined };
  },

  /**
   * the timer of the cleanup of the expired events
   */
  ExpiredCleanupTimer: null,

  /**
   * start the regular removal of the events older than their expiry (every pod runs it: an event removed by another
   * pod is not found, which is fine); the timer does not keep the process alive
   */
  startExpiredCleanup: () => {
    // an init again (the tests) starts it again
    clearInterval(Private.ExpiredCleanupTimer);

    // every day, or as often as the expiry when it is shorter (SMALL_API_EVENTS_EXPIRES_IN): an event is removed at
    // most one interval after it expired
    const expiresIn = ConfigSettings.getEventsExpiresIn();
    const interval = Math.min(EventsConstants.ExpiredCleanupInterval, expiresIn) * 1000;
    console.log(
      `\n${EventsConstants.ServiceName}: the events expire ${expiresIn} s after they were created, checked every ${interval / 1000} s`
    );
    Private.ExpiredCleanupTimer = setInterval(async () => {
      // no logged-in user: the cleanup names itself (no tenant: it reads the schools, then does each log)
      const cleanupUser = EventsConstants.NoLoginUsers.ExpiredCleanup;
      const _ctx = { reqID: 'EventsExpiredCleanup', lang: 'en', userID: cleanupUser, username: cleanupUser };
      try {
        const r = await Public.deleteExpired(_ctx);
        if (r.error) {
          console.log(`\n${EventsConstants.ServiceName}: the cleanup of the expired events failed: ${r.error.message}`);
        }
      } catch (e) {
        console.log(
          `\n${EventsConstants.ServiceName}: the cleanup of the expired events failed: ${CommonUtils.getLogError(e)}`
        );
      }
    }, interval);
    Private.ExpiredCleanupTimer.unref();
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its events: the collection
   * of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection events_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${EventsConstants.ServiceName}: drop the events of the deleted school ${school.id}`);
      const r = await EventsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(`\n${EventsConstants.ServiceName}: failed to drop the events of ${school.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }
    return failure || { status: 200, value: dropped };
  },
};

const Public = {
  /**
   * init: starts the regular removal of the expired events
   */
  init: async () => {
    Private.startExpiredCleanup();
  },

  /**
   * get all for a request
   * req: { query }
   * options: { readPreference? } the options of the read asked by a calling service (in its token: the targets of
   *   its references are read on the primary, { readPreference: DbOpsUtils.Constants.ReadPrimary }), optional
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllForReq: async (req, _ctx, options) => {
    // convert query to mongo build filter: { filter, projection, limit, skip, sort }
    const rf = await RestApiUtils.buildFilterFromReq(req, Validators.Get, _ctx);
    if (rf.error) {
      return rf;
    }
    const filter = rf.value;

    // get all (and expanded too)
    let r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // get corresponding count
    let rCount = await Public.getAllCount(filter, _ctx, options);
    if (rCount.error) {
      return rCount;
    }

    // success
    const metaInfo = RestApiUtils.getMetaInfo(filter, rCount.value, _ctx);
    return {
      status: metaInfo.status,
      value: {
        data: r.value,
        meta: metaInfo.meta,
      },
    };
  },

  /**
   * get all the global events for a request: only portal admins (on the portal school)
   * req: { query }
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllGlobalForReq: async (req, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    const globalCtx = Private.getGlobalCtx(_ctx);
    return await Public.getAllForReq(req, globalCtx);
  },

  /**
   * get one global event: only portal admins (on the portal school)
   * returns { status, value } or { status, error }
   */
  getOneGlobal: async (objID, projection, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    const globalCtx = Private.getGlobalCtx(_ctx);
    return await Public.getOne(objID, projection, globalCtx);
  },

  /**
   * get all
   * filter: { filter?, projection?, limit?, skip?, sort? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAll: async (filter, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAll(config, filter, _ctx, options);
  },

  /**
   * get all count
   * filter: { filter? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAllCount: async (filter, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAllCount(config, filter, _ctx, options);
  },

  /**
   * get all by ids: the objects referenced by another service before it writes them (populateReferences) or a read that
   * decides a write (the roles of a user)
   * options: { readPreference? } the options of the read, built by the caller (populateReferences and the roles of a
   *   user ask the primary, { readPreference: DbOpsUtils.Constants.ReadPrimary }: an object written just before, by
   *   an earlier request or by another service, is found)
   * returns { status, value } or { status, error }
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, options);
  },

  /**
   * get one
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getOne(config, objID, projection, _ctx);
  },

  /**
   * post
   */
  post: async (objInfo, _ctx) => {
    objInfo.type = EventsConstants.Type;
    objInfo.name = objInfo.messageID;

    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);
    objInfo = CommonUtils.patch2obj(objInfo);

    // post
    const r = await DbOpsUtils.post(config, objInfo, _ctx);
    if (r.error) {
      return r;
    }

    // raise a notification for new obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await EventsRest.raiseNotification(Private.Notification.Added, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, null /*default projection */, _ctx);
  },

  /**
   * remove the events older than their expiry (ConfigSettings.getEventsExpiresIn, 5 years by default: the privacy
   * policy says a limited time), in the global log and in the log of each school (the list of the schools, the portal
   * school too); no event or notification is raised for it
   * example: on 2026-12-20, with 5 years, an event of 2021-12-01 is removed, an event of 2022-01-10 is kept
   * a failure is logged and the next logs are still done; the first failure is returned at the end (a call that is too
   * long stops at the time limit of the database: what it removed stays removed, the next cleanup goes on)
   * returns { status, value: the count of removed events } or { status, error }
   */
  deleteExpired: async (_ctx) => {
    // the logs: the global one (no tenant), then the one of each school
    // example: schools school1, school2 -> [undefined, 'school1', 'school2']
    const rSchools = await SchoolsRest.getAll('projection=id', _ctx);
    if (rSchools.error) {
      return rSchools;
    }
    const tenantIDs = [undefined, ...rSchools.value.map((school) => school.id)];

    const expiresIn = ConfigSettings.getEventsExpiresIn() * 1000;
    const expiredBefore = new Date(Date.now() - expiresIn).toISOString();
    const filter = { filter: { createdTimestamp: { $lt: expiredBefore } } };

    let removed = 0;
    let failure = null; // the first failure (the next logs are still done)
    for (const tenantID of tenantIDs) {
      const tenantCtx = { ..._ctx, tenantID };
      const config = await Private.getConfig(tenantCtx);
      const r = await DbOpsUtils.deleteAll(config, filter, tenantCtx);
      if (r.error) {
        const log = tenantID || 'global';
        console.log(
          `\n${EventsConstants.ServiceName}: failed to remove the expired events of ${log}: ${r.error.message}`
        );
        failure ??= r;
        continue;
      }
      removed += r.value;
    }
    return failure || { status: 200, value: removed };
  },

  /**
   * notification
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // a school that was deleted: its events are removed (the events reference no objects of other services)
    if (notification.serviceName === SchoolsRest.Constants.ServiceName) {
      return await Private.onSchoolsNotification(notification, _ctx);
    }

    console.log(
      `\n${EventsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
    );
    return { status: 200, value: false };
  },

  /**
   * translate
   */
  translate: async (obj, _ctx) => {
    // all by name: the details of the event ({school}, {reason}, ...), {target} the target and {user} the user who did
    // it (these two win over a detail with the same name)
    const namedArgs = Private.getNamedArgs(obj?.args);
    const args = { ...namedArgs, target: obj?.target?.name, user: obj?.user?.username };
    const translations = {
      severity: TranslationsUtils.string(obj?.severity, _ctx),
      message: TranslationsUtils.string(obj?.messageID, _ctx, args), // translate with arguments
    };
    return await TranslationsUtils.addTranslations(obj, translations, _ctx);
  },
};

module.exports = {
  ...Public,
  Validators,
  Constants: EventsConstants,
};
