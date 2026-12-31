/**
 * Groups service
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
const StudentsRest = require('../rest/students.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const GroupsConstants = require('./groups.constants.js');
const RolesPermissions = require('../roles.permissions.js');
const GroupsDatabase = require('./groups.database.js');

/**
 * validation
 */
const SchemaStudents = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);

const Schema = {
  Group: Joi.object().keys({
    name: Joi.string().trim().min(1).max(64), // without the spaces around it (only spaces: refused)
    status: Joi.string()
      .min(1)
      .max(64)
      .valid(...Object.values(GroupsConstants.Status)),
    description: Joi.string().min(1).max(1024).allow(null),
    students: SchemaStudents,
  }),
};

const Validators = {
  Get: {
    filter: [
      'id',
      'name',
      'status',
      'description',
      'students.id',
      'students.user.name',
      'schedules.id',
      'schedules.name',
    ], // some have index
    sort: { name: 1 },
    projection: { students: 0, schedules: 0 }, // a group can have many: they are returned only when they are asked for
  },

  Post: Schema.Group.fork(['name', 'students'], (x) => x.required() /*make required */).keys({
    type: Joi.string().valid(GroupsConstants.Type),
  }),

  Put: Schema.Group.min(1), // a change has at least one field

  Patch: Joi.object()
    .keys({
      // for patch allowed operations are set, unset, add, remove
      set: Schema.Group,
      unset: Joi.array().items(Joi.string().min(1).max(128).valid('description')),
      add: Joi.object().keys({
        students: SchemaStudents,
      }),
      remove: Joi.object().keys({
        students: SchemaStudents,
      }),
    })
    .min(1), // a change has at least one operation
};

const Private = {
  Action: BaseServiceUtils.Constants.Action,

  Notification: NotificationsUtils.Constants.Notification,

  ResProjection: { ...BaseServiceUtils.Constants.DefaultProjection },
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
   * the references: the objects of the other services that the groups keep, with the fields that are kept
   */
  getReferences: () => {
    return [
      {
        fieldName: 'students[]',
        service: StudentsRest,
        projection: { id: 1, name: 1, type: 1, status: 1, user: 1, createdTimestamp: 1, modifiedCount: 1 },
      },
      {
        fieldName: 'schedules[]',
        service: SchedulesRest,
        projection: { id: 1, name: 1, type: 1, status: 1, class: 1, createdTimestamp: 1, modifiedCount: 1 },
      },
    ];
  },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: GroupsConstants.ServiceName,
      collection: await GroupsDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: Public.getReferences(),
      notifications: {
        projection: { ...BaseServiceUtils.Constants.DefaultProjection, schedules: 1 },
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
    const rRestrict = await RolesPermissions.restrict(filter, GroupsConstants.ServiceName, _ctx);
    if (rRestrict.error) {
      return rRestrict;
    }

    // get all (and expanded too)
    let r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // without the values that the caller does not see in them, by its roles (RolesPermissions)
    const rAllowed = await RolesPermissions.filterAllowedValues(r.value, GroupsConstants.ServiceName, _ctx);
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
   * get one for a request (GET /groups/:id): as the list of the caller, only one that it sees (another one: 404, as one
   * that does not exist)
   * returns { status, value } or { status, error }
   */
  getOneForReq: async (objID, projection, _ctx) => {
    const filter = { filter: { id: objID }, projection, limit: 1 };
    const rRestrict = await RolesPermissions.restrict(filter, GroupsConstants.ServiceName, _ctx);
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

    const rAllowed = await RolesPermissions.filterAllowedValues(r.value, GroupsConstants.ServiceName, _ctx);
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
   * objInfo: { name, status?, description?, students: [{ id }] }
   */
  post: async (objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    objInfo.type = GroupsConstants.Type;
    objInfo.status = objInfo.status || GroupsConstants.Status.Pending; // add default status if not set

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

    // post
    const r = await DbOpsUtils.post(config, objInfo, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for post
    await EventsRest.raiseEventForObject(GroupsConstants.ServiceName, Private.Action.Post, r.value, r.value, _ctx);

    // raise a notification for new obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await GroupsRest.raiseNotification(Private.Notification.Added, [rnp.value], _ctx);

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
    await EventsRest.raiseEventForObject(GroupsConstants.ServiceName, Private.Action.Delete, r.value, r.value, _ctx);

    // raise a notification for removed obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await GroupsRest.raiseNotification(Private.Notification.Removed, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * put
   * objInfo: { name?, status?, description?, students?: [{ id }] }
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

    // put
    const r = await DbOpsUtils.put(config, objID, objInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for put
    await EventsRest.raiseEventForObject(GroupsConstants.ServiceName, Private.Action.Put, r.value, objInfo, _ctx);

    // raise a notification for modified obj (without the students of the group, they can be very many: the students
    // service reads their ids)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await GroupsRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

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

    // patch
    const r = await DbOpsUtils.patch(config, objID, patchInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for patch
    await EventsRest.raiseEventForObject(GroupsConstants.ServiceName, Private.Action.Patch, r.value, patchInfo, _ctx);

    // raise a notification for modified obj (without the students of the group, they can be very many: the students
    // service reads their ids)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await GroupsRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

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
  Constants: GroupsConstants,
};
