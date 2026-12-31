/**
 * Students service
 */

const Joi = require('joi');

const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const ValidationUtils = require('../../core/utils/validation.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils');
const TranslationsUtils = require('../../core/utils/translations.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const StudentsConstants = require('./students.constants.js');
const RolesPermissions = require('../roles.permissions.js');
const StudentsDatabase = require('./students.database.js');

/**
 * validation
 */
const SchemaClasses = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
  })
);

const Schema = {
  Student: Joi.object().keys({
    classes: SchemaClasses,
  }),
};

const Validators = {
  Get: {
    filter: [
      'id',
      'user.id',
      'user.name',
      'user.email',
      'user.status',
      'classes.id',
      'classes.name',
      'groups.id',
      'groups.name',
      'schedules.id',
      'schedules.name',
      'previousID',
    ], // some have index
    sort: { 'user.name': 1 },
  },

  Post: Schema.Student.fork(['classes'], (x) => x.required() /*make required */).keys({
    id: Joi.string().min(1).max(64).required(),
    type: Joi.string().valid(StudentsConstants.Type),
  }),

  RelinkTraces: Joi.object().keys({
    email: ValidationUtils.email().required(),
    userID: Joi.string().min(1).max(64).required(),
  }),

  Put: Schema.Student.min(1), // a change has at least one field

  Patch: Joi.object()
    .keys({
      // for patch allowed operations are add, remove, set
      set: Schema.Student,
      add: Joi.object().keys({
        classes: SchemaClasses,
      }),
      remove: Joi.object().keys({
        classes: SchemaClasses,
      }),
    })
    .min(1), // a change has at least one operation
};

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Relink: 'relink', // a trace of a deleted account is linked to the user invited again (its new id)
    Remove: 'remove', // the role was removed: the student is kept as a trace (its user is removed)
    AccountDeleted: 'accountDeleted', // the account was deleted: the student is kept as a trace (its user is deleted)
  },

  Notification: NotificationsUtils.Constants.Notification,

  ResProjection: { ...BaseServiceUtils.Constants.DefaultProjection, user: 1 },

  /**
   * keep a student as a trace: the status of its referenced user is deleted or removed (its other fields are kept),
   * with an event
   * returns { status, value } or { status, error }
   */
  putTraceStatus: async (config, studentID, status, _ctx) => {
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const [userRef] = config.references; // user (its status, with its translations)
    const traceInfo = TranslationsUtils.addReferenceTranslations({ 'user.status': status }, userRef, { status }, _ctx);
    const r = await DbOpsUtils.put(config, studentID, traceInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for the trace
    const event = status === UsersRest.Constants.Status.Deleted ? Private.Action.AccountDeleted : Private.Action.Remove;
    const eventObj = { ...r.value, name: r.value.user?.name };
    await EventsRest.raiseEventForObject(StudentsConstants.ServiceName, event, eventObj, { status }, _ctx);

    return r;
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
   * the references: the objects of the other services that the students keep, with the fields that are kept
   */
  getReferences: () => {
    return [
      {
        fieldName: 'user',
        service: UsersRest,
        projection: { id: 1, name: 1, type: 1, status: 1, email: 1, createdTimestamp: 1, modifiedCount: 1 },
        translations: ['status'], // _lang_en.user.status: searched in the language of the UI, as it is shown
      },
      {
        fieldName: 'classes[]',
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
        fieldName: 'groups[]',
        service: GroupsRest,
        projection: {
          id: 1,
          name: 1,
          type: 1,
          description: 1,
          status: 1,
          schedules: 1, // the ones that the student has by this group; schedules[]: the ones where it is added itself
          createdTimestamp: 1,
          modifiedCount: 1,
        },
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
      serviceName: StudentsConstants.ServiceName,
      collection: await StudentsDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: Public.getReferences(),
      notifications: { projection: { ...BaseServiceUtils.Constants.DefaultProjection, user: 1 } } /* for sync+async */,
    };
    return config;
  },

  /**
   * a trace: a referenced user that does not have the role anymore (deleted: the account was deleted, removed: the
   * role was removed); it stays in the lists, the groups and the schedules
   */
  isTrace: (user) => {
    return [UsersRest.Constants.Status.Deleted, UsersRest.Constants.Status.Removed].includes(user?.status);
  },

  /**
   * delete a student: its record is deleted, with an event and a removed notification (the groups and the schedules remove it)
   * returns { status, value } or { status, error } (404 when there is no record)
   */
  deleteStudent: async (config, studentID, _ctx) => {
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.delete(config, studentID, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for delete
    const eventObj = { ...r.value, name: r.value.user?.name };
    await EventsRest.raiseEventForObject(StudentsConstants.ServiceName, Private.Action.Delete, eventObj, r.value, _ctx);

    // raise a notification for removed obj
    const rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    await StudentsRest.raiseNotification(Private.Notification.Removed, [rnp.value], _ctx);

    return r;
  },

  /**
   * the students of the users that are not students of the school anymore (the users notification, removed: the role was
   * removed, or the account was deleted: the notified user is deleted)
   * - a student that never logged in (its referenced user is pending): deleted (an unused invitation leaves nothing)
   * - a trace: not changed
   * - otherwise by the setting of the school (removedMembers):
   *   keep: the student stays as a trace (its referenced user is removed or deleted), with an event; it stays in the
   *   lists, the groups and the schedules
   *   delete: the student is deleted (the groups and the schedules remove it)
   * the students whose referenced user changed are notified with the answers of their writes (the groups and the
   * schedules reference them)
   * users: [ { id, status, ... } ] (as notified by the users service)
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  removeStudents: async (users, _ctx) => {
    const config = await Public.getConfig(_ctx);

    // the setting of the school
    const rSettings = await SchoolsRest.getSettings(_ctx.tenantID, _ctx);
    if (rSettings.error) {
      return rSettings;
    }
    const keepTraces = rSettings.value.removedMembers === SchoolsRest.Constants.Settings.RemovedMembers.Keep;

    const changedStudents = []; // the traces, as their writes answered them (never read again)
    let failure = null; // the first failure (the next users are still done)
    for (const user of users) {
      // the notification is handled in the request that wrote (a record created just before): read the primary
      const rStudent = await DbOpsUtils.getOne(config, user.id, { _id: 0, id: 1, user: 1 }, _ctx, {
        readPreference: DbOpsUtils.Constants.ReadPrimary,
      });
      if (rStudent.status === 404) {
        continue;
      }
      if (rStudent.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to read the student of the user ${user.id}: ${rStudent.error.message}`
        );
        failure ??= rStudent;
        continue;
      }

      // already a trace
      const studentUser = rStudent.value.user;
      if (Public.isTrace(studentUser)) {
        continue;
      }

      // deleted: an invitation that was not used, or by the setting of the school
      const neverJoined = studentUser?.status === UsersRest.Constants.Status.Pending;
      if (neverJoined || !keepTraces) {
        console.log(`\n${StudentsConstants.ServiceName}: delete the student ${user.id} (never joined: ${neverJoined})`);
        const rDelete = await Public.deleteStudent(config, user.id, _ctx);
        if (rDelete.error && rDelete.status !== 404) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to delete the student ${user.id}: ${rDelete.error.message}`
          );
          failure ??= rDelete;
        }
        continue;
      }

      // a trace: deleted (the account was deleted) or removed (the role was removed)
      const accountDeleted = user.status === UsersRest.Constants.Status.Deleted;
      const traceStatus = accountDeleted ? UsersRest.Constants.Status.Deleted : UsersRest.Constants.Status.Removed;
      console.log(`\n${StudentsConstants.ServiceName}: keep the student ${user.id} as a trace, ${traceStatus}`);
      const rTrace = await Private.putTraceStatus(config, user.id, traceStatus, _ctx);
      if (rTrace.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to keep the student ${user.id} as a trace: ${rTrace.error.message}`
        );
        failure ??= rTrace;
        continue;
      }
      const rnp = BaseServiceUtils.getProjectedResponse(
        rTrace,
        config.notifications.projection /* for sync+async */,
        _ctx
      );
      changedStudents.push(rnp.value);
    }

    // the changed students are notified, also after a failure: the answers of their writes (the object of a write is its
    // result, a read could be answered by a secondary that does not have it yet)
    const changedIDs = changedStudents.map((item) => item.id);
    if (changedStudents.length) {
      console.log(
        `\n${StudentsConstants.ServiceName}: notify the changed students ${JSON.stringify(
          changedIDs,
          CommonUtils.stringifyList
        )}`
      );
      await StudentsRest.raiseNotification(Private.Notification.Modified, changedStudents, _ctx);
    }

    return failure || { status: 200, value: changedIDs };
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
    const rRestrict = await RolesPermissions.restrict(filter, StudentsConstants.ServiceName, _ctx);
    if (rRestrict.error) {
      return rRestrict;
    }

    // get all (and expanded too)
    let r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // without the values that the caller does not see in them, by its roles (RolesPermissions)
    const rAllowed = await RolesPermissions.filterAllowedValues(r.value, StudentsConstants.ServiceName, _ctx);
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
   * objInfo: { id, classes: [{ id }] }
   * notifiedUser: the user of a users notification (the answer of the write that notified it, passed by the handler,
   * never from a request): the user reference is filled from it, it is not read again
   */
  post: async (objInfo, _ctx, notifiedUser) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    objInfo.type = StudentsConstants.Type;

    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys
    objInfo.user = objInfo.id;

    // { serviceName, collection, references, notifications.projection }
    const config = await Public.getConfig(_ctx);

    // populate references (the user of a users notification is not read again)
    const [userRef] = config.references;
    const writtenTargets = { [userRef.fieldName]: notifiedUser };
    let rf = await ReferencesUtils.populateReferences(
      { ...config, fillReferences: true },
      objInfo,
      _ctx,
      writtenTargets
    );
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
    const eventObj = { ...r.value, name: r.value.user.name };
    await EventsRest.raiseEventForObject(StudentsConstants.ServiceName, Private.Action.Post, eventObj, r.value, _ctx);

    // raise a notification for new obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await StudentsRest.raiseNotification(Private.Notification.Added, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * delete: removes the student role of the user in the current school (the one way to remove a member: the user and
   * its other roles are kept); the student follows the removed role (the users notification): it stays as a trace or
   * it is deleted, by the setting of the school
   */
  delete: async (objID, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // a student of the school: it decides the write (a trace is deleted, a member loses its role), read on the
    // primary (a trace made by the request before is seen)
    const config = await Public.getConfig(_ctx);
    const rget = await DbOpsUtils.getOne(config, objID, Private.ResProjection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rget.error) {
      return rget;
    }

    // a trace (its role was already removed, or its account was deleted): it is deleted now, its references follow
    // (the removed notification)
    if (Public.isTrace(rget.value.user)) {
      console.log(`\n${StudentsConstants.ServiceName}: delete the trace of the student ${objID}`);
      const rDelete = await Public.deleteStudent(config, objID, _ctx);
      if (rDelete.error) {
        return rDelete;
      }

      return BaseServiceUtils.getProjectedResponse(rget, Private.ResProjection, _ctx);
    }

    // remove the role
    const patchInfo = { remove: { schools: [{ id: _ctx.tenantID, roles: [StudentsConstants.Type] }] } };
    const rRole = await UsersRest.patchSchool(objID, patchInfo, _ctx);
    if (rRole.error) {
      return rRole;
    }

    // the student follows the removed role (done by the users notification; a student kept without its role by an
    // earlier version is done now)
    const user = { ...rget.value.user, id: objID };
    const rRemove = await Public.removeStudents([user], _ctx);
    if (rRemove.error) {
      return rRemove;
    }

    // success
    return BaseServiceUtils.getProjectedResponse(rget, Private.ResProjection, _ctx);
  },

  /**
   * link the traces of a deleted account to the user invited again, by its email (called by the invite, before the
   * user gets its role, whatever the role): the students of the school with this email and another id take the id of
   * the user; their referenced user stays deleted until the user has the role again and logs in
   * (see onUsersAddedOrModified); the groups and the schedules follow the new id
   * (the modified notification has previousID)
   * objInfo: { email, userID }
   * a failure is logged and the next traces are still done; the first failure is returned at the end
   * returns { status, value: [ the previous ids ] } or { status, error }
   */
  relinkTraces: async (objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Public.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.RelinkTraces.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // the traces of a deleted account with this email (read on the primary: an account deleted just before has its
    // traces there)
    const config = await Public.getConfig(_ctx);
    const filter = {
      filter: {
        'user.email': objInfo.email,
        'user.status': UsersRest.Constants.Status.Deleted,
        id: { $ne: objInfo.userID },
      },
      projection: { _id: 0, id: 1 },
    };
    const rTraces = await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
    if (rTraces.error) {
      return rTraces;
    }

    const previousIDs = [];
    let failure = null; // the first failure (the next traces are still done)
    for (const trace of rTraces.value) {
      console.log(`\n${StudentsConstants.ServiceName}: link the trace ${trace.id} to the user ${objInfo.userID}`);
      const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
      // previousID: a group or a schedule that still has it (its notification was lost) gets the new id by a resync
      const linked = { id: objInfo.userID, 'user.id': objInfo.userID, previousID: trace.id };
      const r = await DbOpsUtils.put(config, trace.id, linked, projection, _ctx);
      if (r.error) {
        console.log(`\n${StudentsConstants.ServiceName}: failed to link the trace ${trace.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }

      // raise event for the link
      const eventObj = { ...r.value, name: r.value.user?.name };
      const eventInfo = { previousID: trace.id };
      await EventsRest.raiseEventForObject(
        StudentsConstants.ServiceName,
        Private.Action.Relink,
        eventObj,
        eventInfo,
        _ctx
      );

      // the groups and the schedules follow the new id (previousID), then the referenced user
      const rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
      await StudentsRest.raiseNotification(
        Private.Notification.Modified,
        [{ ...rnp.value, previousID: trace.id }],
        _ctx
      );

      previousIDs.push(trace.id);
    }

    return failure || { status: 200, value: previousIDs };
  },

  /**
   * put
   * objInfo: { classes: [{ id }] }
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

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);

    // put
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.put(config, objID, objInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for put
    const eventObj = { ...r.value, name: r.value.user.name };
    await EventsRest.raiseEventForObject(StudentsConstants.ServiceName, Private.Action.Put, eventObj, objInfo, _ctx);

    // raise a notification for modified obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await StudentsRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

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

    // populate references
    const configRef = { ...config, fillReferences: true };
    let rf = await ReferencesUtils.populateReferences(configRef, [patchInfo.set, patchInfo.add], _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(patchInfo.set, _ctx);

    // patch
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.patch(config, objID, patchInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for patch
    const eventO = { ...r.value, name: r.value.user.name };
    await EventsRest.raiseEventForObject(StudentsConstants.ServiceName, Private.Action.Patch, eventO, patchInfo, _ctx);

    // raise a notification for modified obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await StudentsRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, Private.ResProjection, _ctx);
  },

  /**
   * translate
   */
  translate: async (obj, _ctx) => {
    const translations = {};
    return await TranslationsUtils.addTranslations(obj, translations, _ctx);
  },
};

module.exports = {
  ...Public,
  Validators,
  Constants: StudentsConstants,
};
