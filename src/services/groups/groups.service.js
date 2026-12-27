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

const CacheService = require('../cache/cache.service.js');
const EventsRest = require('../rest/events.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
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

  /**
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: GroupsConstants.ServiceName,
      collection: await GroupsDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: [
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
      ],
      notifications: {
        projection: { ...BaseServiceUtils.Constants.DefaultProjection, students: 1 },
      } /* for sync+async */,
    };
    return config;
  },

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
   * notify the groups that changed (modified): the schedules keep the students of their groups
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedGroups: async (config, groupsIDs, _ctx) => {
    if (!groupsIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the groups were just written by updateMany (no object in its answer): read on the primary
    const rGroups = await DbOpsUtils.getAllByIDs(config, groupsIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rGroups.error) {
      return rGroups;
    }

    console.log(`\n${GroupsConstants.ServiceName}: notify the changed groups ${JSON.stringify(groupsIDs)}`);
    await GroupsRest.raiseNotification(Private.Notification.Modified, rGroups.value, _ctx);
    return { status: 200, value: groupsIDs };
  },

  /**
   * students notification: the students referenced by the groups (students[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the student was deleted): it is removed from the groups (and these groups are notified)
   * (a student is put in a group by the edit of the group, not by a notification)
   * the groups whose referenced students changed are notified (the schedules keep the students of their groups)
   * a failure is logged and the next students are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onStudentsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [studentsRef] = config.references; // students[] (the references: students[], schedules[])
    const changedGroupsIDs = new Set();
    let failure = null; // the first failure (the next students are still done)

    // the modified students, where they are referenced
    for (const student of notification[Private.Notification.Modified] || []) {
      // a trace linked to the user invited again: its references take its new id first
      if (student.previousID) {
        const rID = await DbOpsUtils.updateManyReferencesID(config, studentsRef, student.previousID, student.id, _ctx);
        if (rID.error) {
          console.log(
            `\n${GroupsConstants.ServiceName}: failed to link the referenced student ${student.id}: ${rID.error.message}`
          );
          failure ??= rID;
          continue;
        }
        rID.ids.forEach((id) => changedGroupsIDs.add(id));
      }

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to update the referenced student ${student.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedGroupsIDs.add(id));
    }

    // the deleted students
    for (const student of notification[Private.Notification.Removed] || []) {
      console.log(`\n${GroupsConstants.ServiceName}: remove the deleted student ${student.id} from the groups`);
      // the groups that have it (they are notified)
      const rGroups = await DbOpsUtils.getAllByReference(
        config,
        studentsRef,
        student.id,
        { _id: 0, id: 1 },
        _ctx,
        { readPreference: DbOpsUtils.Constants.ReadPrimary } // the notification is handled in the request that wrote: read the primary
      );
      if (rGroups.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the student ${student.id}: ${rGroups.error.message}`
        );
        failure ??= rGroups;
        continue;
      }
      rGroups.value.forEach((item) => changedGroupsIDs.add(item.id));

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the student ${student.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    // the changed groups are notified, also after a failure
    const rNotify = await Private.notifyChangedGroups(config, [...changedGroupsIDs], _ctx);
    return failure || rNotify;
  },

  /**
   * schedules notification: a schedule is in the schedules of its groups (the groups it lists)
   * - added, modified: the schedule is added to its groups (the ones that do not have it yet), removed from the
   *   groups that are not in it anymore (a group removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the groups
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [, schedulesRef] = config.references; // schedules[] (the references: students[], schedules[])

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the groups of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.groups)) {
        const scheduleGroupsIDs = schedule.groups.map((group) => group.id);

        // added to its groups
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleGroupsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${GroupsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the groups that are not in it anymore
        const otherGroups = { filter: { id: { $nin: scheduleGroupsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherGroups
        );
        if (rRemove.error) {
          console.log(
            `\n${GroupsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(`\n${GroupsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the groups`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its groups: the collection
   * of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection groups_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${GroupsConstants.ServiceName}: drop the groups of the deleted school ${school.id}`);
      const r = await GroupsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(`\n${GroupsConstants.ServiceName}: failed to drop the groups of ${school.id}: ${r.error.message}`);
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
      return Private.errorNoTenant(_ctx);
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
      return Private.errorNoTenant(_ctx);
    }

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
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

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
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await CacheService.getAllByIDs(config, ids, projection, _ctx, options);
  },

  /**
   * get one for a request (GET /groups/:id): as the list of the caller, only one that it sees (another one: 404, as one
   * that does not exist)
   * returns { status, value } or { status, error }
   */
  getOneForReq: async (objID, projection, _ctx) => {
    // not restricted (an admin, a call of another service): only the fields of the answer
    if (!RolesPermissions.isRestricted(_ctx)) {
      return await Public.getOne(objID, projection, _ctx);
    }

    // the group with all its fields (from the cache when it has it): the rules need fields that the answer may not have
    const r = await Public.getOne(objID, {} /*all the fields*/, _ctx);
    if (r.error && r.status !== 404) {
      return r;
    }

    // only one that is allowed for the caller; another one is answered as one that does not exist
    const rIsAllowed = await RolesPermissions.isAllowed(r.value, GroupsConstants.ServiceName, _ctx);
    if (rIsAllowed.error) {
      return rIsAllowed;
    }
    if (!rIsAllowed.value) {
      const msg = 'Not found';
      return { status: 404, error: { message: msg, error: new Error(msg) } };
    }

    // the fields of the answer, without the values that the caller does not see in them
    const value = CommonUtils.applyProjection(r.value, projection);
    const rAllowed = await RolesPermissions.filterAllowedValues([value], GroupsConstants.ServiceName, _ctx);
    if (rAllowed.error) {
      return rAllowed;
    }
    return { status: 200, value };
  },

  /**
   * get one (from the cache when it has it)
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await CacheService.getOne(config, objID, projection, _ctx);
  },

  /**
   * post
   */
  post: async (objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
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
      return Private.errorNoTenant(_ctx);
    }

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);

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
   */
  put: async (objID, objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Put.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);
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

    // raise a notification for modified obj: it has the students of the group, so a removed student loses only this
    // group (the students service removes it from the students that are not listed)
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
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Patch.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }
    patchInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);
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

    // raise a notification for modified obj: it has the students of the group, so a removed student loses only this
    // group (the students service removes it from the students that are not listed)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await GroupsRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * notification: the objects referenced by the groups follow their sources (each source has its own flow)
   * - students: the students referenced by the groups (the groups whose referenced students changed are notified)
   * - schedules: a schedule is in the schedules of its groups
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    switch (notification.serviceName) {
      case SchoolsRest.Constants.ServiceName:
        return await Private.onSchoolsNotification(notification, _ctx);
      case StudentsRest.Constants.ServiceName:
        return await Private.onStudentsNotification(notification, _ctx);
      case SchedulesRest.Constants.ServiceName:
        return await Private.onSchedulesNotification(notification, _ctx);
      default:
        console.log(
          `\n${GroupsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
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
