/**
 * Schedules service
 */

const Joi = require('joi');

const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils.js');
const TranslationsUtils = require('../../core/utils/translations.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const EventsRest = require('../rest/events.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const LocationsRest = require('../rest/locations.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const SchedulesConstants = require('./schedules.constants.js');
const RolesPermissions = require('../roles.permissions.js');
const SchedulesDatabase = require('./schedules.database.js');

/**
 * validation
 */
const SchemaStudents = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);
const SchemaProfessors = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);
const SchemaGroups = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);
const SchemaScheduleLocationAdd = Joi.array().items(
  Joi.object().keys({
    timestamp: Joi.string().isoDate().required(), // kept as an iso string (a date would be converted to a Date object)
    frequency: Joi.string()
      .min(1)
      .max(64)
      .valid(...Object.values(SchedulesConstants.Frequency))
      .required(),
    location: Joi.string().min(1).max(64).required(),
    status: Joi.string()
      .min(1)
      .max(64)
      .valid(...Object.values(SchedulesConstants.Status)),
  })
);
const SchemaScheduleLocationRemove = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);

const Schema = {
  Schedule: Joi.object().keys({
    name: Joi.string().trim().min(1).max(64), // without the spaces around it (only spaces: refused)
    status: Joi.string()
      .min(1)
      .max(64)
      .valid(...Object.values(SchedulesConstants.Status)),
    schedules: SchemaScheduleLocationAdd,
    professors: SchemaProfessors,
    groups: SchemaGroups,
    students: SchemaStudents,
  }),
};

const Validators = {
  Get: {
    filter: [
      'id',
      'name',
      'class.id',
      'class.name',
      'status',
      'schedules.id',
      'schedules.location.id',
      'schedules.location.name',
      'professors.id',
      'professors.user.name',
      'groups.id',
      'groups.name',
      'students.id',
      'students.user.name',
    ], // some have index
    sort: { name: 1 },
  },

  Post: Schema.Schedule.fork(
    ['name', 'schedules', 'professors', 'groups', 'students'],
    (x) => x.required() /*make required */
  ).keys({
    class: Joi.string().min(1).max(64).required(), // class can be set only on post
    type: Joi.string().valid(SchedulesConstants.Type),
  }),

  Put: Schema.Schedule.min(1), // a change has at least one field

  Patch: Joi.object()
    .keys({
      // for patch allowed operations are set, add, remove
      set: Schema.Schedule,
      add: Joi.object().keys({
        schedules: SchemaScheduleLocationAdd,
        professors: SchemaProfessors,
        groups: SchemaGroups,
        students: SchemaStudents,
      }),
      remove: Joi.object().keys({
        schedules: SchemaScheduleLocationRemove,
        professors: SchemaProfessors,
        groups: SchemaGroups,
        students: SchemaStudents,
      }),
    })
    .min(1), // a change has at least one operation
};

const Private = {
  Action: BaseServiceUtils.Constants.Action,

  Notification: NotificationsUtils.Constants.Notification,

  ResProjection: { ...BaseServiceUtils.Constants.DefaultProjection, class: 1 },

  /**
   * generate and add inner schedules ids
   */
  addInnerSchedulesIDs: (objs, _ctx) => {
    for (const objInfo of objs) {
      for (const s of objInfo?.schedules || []) {
        s.id = s.id || CommonUtils.uuidc();
      }
    }
  },
};

const Public = {
  /**
   * get error response for missing tenant
   */
  errorNoTenant: (_ctx) => {
    const msg = 'Missing tenant';
    console.log(`\nError: ${msg}`);
    return {
      status: 400,
      error: { message: msg, error: new Error(msg) },
    };
  },

  /**
   * a deleted class or location, as the schedules keep it: its referenced fields, with the status deleted, and one more
   * change than its last version (modifiedCount), so it is newer than every referenced version (they are all updated,
   * see DbOpsUtils.updateManyReferences) and a late notification of an older change does not bring it back
   * example: { id: 'class1', name: 'Physics', status: 'active', modifiedCount: 3, extra: 1 }
   *   -> { id: 'class1', name: 'Physics', status: 'deleted', modifiedCount: 4 }
   * (without a modifiedCount it has none: it is updated everywhere it is referenced)
   */
  getDeletedReference: (obj, ref) => {
    // its referenced fields: { id: 'class1', name: 'Physics', status: 'active', modifiedCount: 3 }
    const deletedObj = CommonUtils.getProjectedObj(obj, ref.projection);

    // marked deleted: { ..., status: 'deleted' }
    deletedObj.status = SchedulesConstants.ReferenceStatus.Deleted;

    // newer than its last version: { ..., modifiedCount: 4 }
    if (typeof deletedObj.modifiedCount === 'number') {
      deletedObj.modifiedCount += 1;
    }

    return deletedObj;
  },

  /**
   * the references: the objects of the other services that the schedules keep, with the fields that are kept
   */
  getReferences: () => {
    return [
      {
        fieldName: 'class',
        service: ClassesRest,
        projection: {
          id: 1,
          name: 1,
          type: 1,
          status: 1,
          description: 1,
          credits: 1,
          required: 1,
          createdTimestamp: 1,
          modifiedCount: 1,
        },
      },
      {
        fieldName: 'schedules[].location',
        service: LocationsRest,
        projection: { id: 1, name: 1, type: 1, status: 1, address: 1, createdTimestamp: 1, modifiedCount: 1 },
      },
      {
        fieldName: 'professors[]',
        service: ProfessorsRest,
        projection: { id: 1, name: 1, type: 1, status: 1, user: 1, createdTimestamp: 1, modifiedCount: 1 },
      },
      {
        fieldName: 'groups[]',
        service: GroupsRest,
        projection: {
          id: 1,
          name: 1,
          type: 1,
          status: 1,
          description: 1,
          createdTimestamp: 1,
          modifiedCount: 1,
        },
      },
      {
        fieldName: 'students[]',
        service: StudentsRest,
        projection: { id: 1, name: 1, type: 1, status: 1, user: 1, createdTimestamp: 1, modifiedCount: 1 },
      },
    ];
  },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: SchedulesConstants.ServiceName,
      collection: await SchedulesDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: Public.getReferences(),
      notifications: {
        projection: {
          ...BaseServiceUtils.Constants.DefaultProjection,
          class: 1,
          schedules: 1,
          professors: 1,
          groups: 1,
          students: 1,
        },
      } /* for sync+async */,
    };
    return config;
  },

  /**
   * init
   */
  init: async () => {},

  /**
   * get all for a request
   * req: { query }
   * options: { readPreference? } the options of the read asked by a calling service (in its token: the targets of
   *   its references are read on the primary, { readPreference: DbOpsUtils.Constants.ReadPrimary }), optional
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllForReq: async (req, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // convert query to mongo build filter: { filter, projection, limit, skip, sort }
    const rf = await RestApiUtils.buildFilterFromReq(req, Validators.Get, _ctx);
    if (rf.error) {
      return rf;
    }
    const filter = rf.value;

    // only what the caller sees, by its roles (RolesPermissions)
    const rRestrict = await RolesPermissions.restrict(filter, SchedulesConstants.ServiceName, _ctx);
    if (rRestrict.error) {
      return rRestrict;
    }

    // get all (and expanded too)
    let r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // without the values that the caller does not see in them, by its roles (RolesPermissions)
    const rAllowed = await RolesPermissions.filterAllowedValues(r.value, SchedulesConstants.ServiceName, _ctx);
    if (rAllowed.error) {
      return rAllowed;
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
   * get all
   * filter: { filter?, projection?, limit?, skip?, sort? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAll: async (filter, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    const config = await Public.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAll(config, filter, _ctx, options);
  },

  /**
   * get all count
   * filter: { filter? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAllCount: async (filter, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    const config = await Public.getConfig(_ctx); // { serviceName, collection }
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
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    const config = await Public.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, options);
  },

  /**
   * get one for a request (GET /schedules/:id): as the list of the caller, only one that it sees (another one: 404, as one
   * that does not exist)
   * returns { status, value } or { status, error }
   */
  getOneForReq: async (objID, projection, _ctx) => {
    const filter = { filter: { id: objID }, projection, limit: 1 };
    const rRestrict = await RolesPermissions.restrict(filter, SchedulesConstants.ServiceName, _ctx);
    if (rRestrict.error) {
      return rRestrict;
    }

    // not restricted (an admin, a call of another service)
    if (!rRestrict.value) {
      return await Public.getOne(objID, projection, _ctx);
    }

    const r = await Public.getAll(filter, _ctx);
    if (r.error) {
      return r;
    }

    if (!r.value.length) {
      const msg = 'Not found';
      return { status: 404, error: { message: msg, error: new Error(msg) } };
    }

    const rAllowed = await RolesPermissions.filterAllowedValues(r.value, SchedulesConstants.ServiceName, _ctx);
    if (rAllowed.error) {
      return rAllowed;
    }

    return { status: 200, value: r.value[0] };
  },

  /**
   * get one
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    const config = await Public.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getOne(config, objID, projection, _ctx);
  },

  /**
   * post
   * objInfo: {
   *   name, class, status?, schedules: [{ timestamp, frequency, location, status? }],
   *   professors: [{ id }], groups: [{ id }], students: [{ id }]
   * }
   */
  post: async (objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    objInfo.type = SchedulesConstants.Type;
    objInfo.status = objInfo.status || SchedulesConstants.Status.Pending; // add default status if not set

    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Public.getConfig(_ctx);

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);
    objInfo = CommonUtils.patch2obj(objInfo);

    // add ids to inner schedules
    Private.addInnerSchedulesIDs([objInfo], _ctx);

    // post
    const r = await DbOpsUtils.post(config, objInfo, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for post
    await EventsRest.raiseEventForObject(SchedulesConstants.ServiceName, Private.Action.Post, r.value, r.value, _ctx);

    // raise a notification for new obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await SchedulesRest.raiseNotification(Private.Notification.Added, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // { serviceName, collection, references, notifications.projection }
    const config = await Public.getConfig(_ctx);

    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.delete(config, objID, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for delete
    await EventsRest.raiseEventForObject(SchedulesConstants.ServiceName, Private.Action.Delete, r.value, r.value, _ctx);

    // raise a notification for removed obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await SchedulesRest.raiseNotification(Private.Notification.Removed, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * put
   * objInfo: {
   *   name?, status?, schedules?: [{ timestamp, frequency, location, status? }],
   *   professors?: [{ id }], groups?: [{ id }], students?: [{ id }]
   * }
   */
  put: async (objID, objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Put.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Public.getConfig(_ctx);
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);

    // add ids to inner schedules
    Private.addInnerSchedulesIDs([objInfo], _ctx);

    // put
    const r = await DbOpsUtils.put(config, objID, objInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for put
    await EventsRest.raiseEventForObject(SchedulesConstants.ServiceName, Private.Action.Put, r.value, objInfo, _ctx);

    // raise a notification for modified obj: it has the professors, groups and students of the schedule, so a removed
    // one loses only this schedule (the professors, groups and students that are not listed lose it)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await SchedulesRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * patch
   */
  patch: async (objID, patchInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Patch.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }
    patchInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Public.getConfig(_ctx);
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // populate references
    const configRef = { ...config, fillReferences: true };
    let rf = await ReferencesUtils.populateReferences(configRef, [patchInfo.set, patchInfo.add], _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(patchInfo.set, _ctx);

    // add ids to inner schedules
    Private.addInnerSchedulesIDs([patchInfo.set, patchInfo.add], _ctx);

    // patch
    const r = await DbOpsUtils.patch(config, objID, patchInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for patch
    await EventsRest.raiseEventForObject(
      SchedulesConstants.ServiceName,
      Private.Action.Patch,
      r.value,
      patchInfo,
      _ctx
    );

    // raise a notification for modified obj: it has the professors, groups and students of the schedule, so a removed
    // one loses only this schedule (the professors, groups and students that are not listed lose it)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await SchedulesRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * translate
   */
  translate: async (obj, _ctx) => {
    const translations = {
      status: TranslationsUtils.string(obj?.status, _ctx),
    };

    return await TranslationsUtils.addTranslations(obj, translations, _ctx);
  },
};

module.exports = {
  ...Public,
  Validators,
  Constants: SchedulesConstants,
};
