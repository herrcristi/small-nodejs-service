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

const CacheService = require('../cache/cache.service.js');
const EventsRest = require('../rest/events.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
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
      'groups.students.id',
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
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: SchedulesConstants.ServiceName,
      collection: await SchedulesDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: [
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
            students: 1,
            createdTimestamp: 1,
            modifiedCount: 1,
          },
        },
        {
          fieldName: 'students[]',
          service: StudentsRest,
          projection: { id: 1, name: 1, type: 1, status: 1, user: 1, createdTimestamp: 1, modifiedCount: 1 },
        },
      ],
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
   * generate and add inner schedules ids
   */
  addInnerSchedulesIDs: (objs, _ctx) => {
    for (const objInfo of objs) {
      for (const s of objInfo?.schedules || []) {
        s.id = s.id || CommonUtils.uuidc();
      }
    }
  },

  /**
   * a deleted class or location, as the schedules keep it: its referenced fields, with the status deleted, and one more
   * change than its last version (modifiedCount), so it is newer than every referenced version (they are all updated, see
   * DbOpsUtils.updateManyReferences) and a late notification of an older change does not bring it back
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
   * notify the schedules that changed (modified): the students, professors and groups keep the class of their schedules
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedSchedules: async (config, schedulesIDs, _ctx) => {
    if (!schedulesIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the schedules were just written by updateMany (no object in its answer): read on the primary
    const rSchedules = await DbOpsUtils.getAllByIDs(config, schedulesIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rSchedules.error) {
      return rSchedules;
    }

    console.log(`\n${SchedulesConstants.ServiceName}: notify the changed schedules ${JSON.stringify(schedulesIDs)}`);
    await SchedulesRest.raiseNotification(Private.Notification.Modified, rSchedules.value, _ctx);
    return { status: 200, value: schedulesIDs };
  },

  /**
   * classes notification: the classes referenced by the schedules (class)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the schedules keep the referenced class, with the status deleted (they are notified)
   * (a class is given to a schedule by the edit of the schedule, not by a notification)
   * the schedules whose class changed are notified (the students, professors and groups keep the class of their schedules)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [classRef] = config.references; // class (the references: class, schedules[].location, professors[], groups[], students[])
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted classes: the schedules keep them, marked deleted (the schedules that have them are notified)
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: the schedules keep the deleted class ${schoolClass.id}, marked deleted`
      );
      const deletedClass = Private.getDeletedReference(schoolClass, classRef); // { id, name, ..., status: 'deleted' }
      const rDeleted = await DbOpsUtils.updateManyReferences(config, classRef, deletedClass, _ctx);
      if (rDeleted.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to mark the deleted class ${schoolClass.id}: ${rDeleted.error.message}`
        );
        failure ??= rDeleted;
        continue;
      }
      rDeleted.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the changed schedules are notified, also after a failure
    const rNotify = await Private.notifyChangedSchedules(config, [...changedSchedulesIDs], _ctx);
    return failure || rNotify;
  },

  /**
   * locations notification: the locations referenced by the schedules (schedules[].location)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the location was deleted): the times keep the referenced location, with the status deleted
   * (a location is given by the edit of the schedule)
   * nothing is notified (the other services do not keep the locations of the schedules)
   * a failure is logged and the next locations are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onLocationsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [, locationsRef] = config.references; // schedules[].location (the references: class, schedules[].location, professors[], groups[], students[])
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next locations are still done)

    // the modified locations, where they are referenced
    for (const location of notification[Private.Notification.Modified] || []) {
      const referencedLocation = CommonUtils.getProjectedObj(location, locationsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, locationsRef, referencedLocation, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced location ${location.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted locations: the times keep them, marked deleted
    for (const location of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: the schedules keep the deleted location ${location.id}, marked deleted`
      );
      const deletedLocation = Private.getDeletedReference(location, locationsRef); // { id, name, ..., status: 'deleted' }
      const rDeleted = await DbOpsUtils.updateManyReferences(config, locationsRef, deletedLocation, _ctx);
      if (rDeleted.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to mark the deleted location ${location.id}: ${rDeleted.error.message}`
        );
        failure ??= rDeleted;
        continue;
      }
      rDeleted.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    return failure || { status: 200, value: [...changedSchedulesIDs] };
  },

  /**
   * professors notification: the professors referenced by the schedules (professors[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the professor was deleted): it is removed from the schedules
   * (a professor is put in a schedule by the edit of the schedule, not by a notification)
   * nothing is notified (the other services do not keep the professors of the schedules)
   * a failure is logged and the next professors are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onProfessorsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [, , professorsRef] = config.references; // professors[] (the references: class, schedules[].location, professors[], groups[], students[])
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next professors are still done)

    // the modified professors, where they are referenced
    for (const professor of notification[Private.Notification.Modified] || []) {
      // a trace linked to the user invited again: its references take its new id first
      if (professor.previousID) {
        const rID = await DbOpsUtils.updateManyReferencesID(
          config,
          professorsRef,
          professor.previousID,
          professor.id,
          _ctx
        );
        if (rID.error) {
          console.log(
            `\n${SchedulesConstants.ServiceName}: failed to link the referenced professor ${professor.id}: ${rID.error.message}`
          );
          failure ??= rID;
          continue;
        }
        rID.ids.forEach((id) => changedSchedulesIDs.add(id));
      }

      const referencedProfessor = CommonUtils.getProjectedObj(professor, professorsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, professorsRef, referencedProfessor, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced professor ${professor.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted professors
    for (const professor of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: remove the deleted professor ${professor.id} from the schedules`
      );

      const referencedProfessor = CommonUtils.getProjectedObj(professor, professorsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, professorsRef, referencedProfessor, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to remove the professor ${professor.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedSchedulesIDs] };
  },

  /**
   * groups notification: the groups referenced by the schedules (groups[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the group was deleted): it is removed from the schedules
   * (a group is put in a schedule by the edit of the schedule, not by a notification)
   * nothing is notified (the other services do not keep the groups of the schedules)
   * a failure is logged and the next groups are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onGroupsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [, , , groupsRef] = config.references; // groups[] (the references: class, schedules[].location, professors[], groups[], students[])
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next groups are still done)

    // the modified groups, where they are referenced
    for (const group of notification[Private.Notification.Modified] || []) {
      const referencedGroup = CommonUtils.getProjectedObj(group, groupsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, groupsRef, referencedGroup, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced group ${group.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted groups
    for (const group of notification[Private.Notification.Removed] || []) {
      console.log(`\n${SchedulesConstants.ServiceName}: remove the deleted group ${group.id} from the schedules`);

      const referencedGroup = CommonUtils.getProjectedObj(group, groupsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, referencedGroup, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to remove the group ${group.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedSchedulesIDs] };
  },

  /**
   * students notification: the students referenced by the schedules (students[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the student was deleted): it is removed from the schedules
   * (a student is put in a schedule by the edit of the schedule, not by a notification)
   * nothing is notified (the other services do not keep the students of the schedules)
   * a failure is logged and the next students are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onStudentsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    const [, , , , studentsRef] = config.references; // students[] (the references: class, schedules[].location, professors[], groups[], students[])
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next students are still done)

    // the modified students, where they are referenced
    for (const student of notification[Private.Notification.Modified] || []) {
      // a trace linked to the user invited again: its references take its new id first
      if (student.previousID) {
        const rID = await DbOpsUtils.updateManyReferencesID(config, studentsRef, student.previousID, student.id, _ctx);
        if (rID.error) {
          console.log(
            `\n${SchedulesConstants.ServiceName}: failed to link the referenced student ${student.id}: ${rID.error.message}`
          );
          failure ??= rID;
          continue;
        }
        rID.ids.forEach((id) => changedSchedulesIDs.add(id));
      }

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced student ${student.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted students
    for (const student of notification[Private.Notification.Removed] || []) {
      console.log(`\n${SchedulesConstants.ServiceName}: remove the deleted student ${student.id} from the schedules`);

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to remove the student ${student.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedSchedulesIDs] };
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its schedules: the collection
   * of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection schedules_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${SchedulesConstants.ServiceName}: drop the schedules of the deleted school ${school.id}`);
      const r = await SchedulesDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to drop the schedules of ${school.id}: ${r.error.message}`
        );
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
   * get one for a request (GET /schedules/:id): as the list of the caller, only one that it sees (another one: 404, as one
   * that does not exist)
   * returns { status, value } or { status, error }
   */
  getOneForReq: async (objID, projection, _ctx) => {
    // not restricted (an admin, a call of another service): only the fields of the answer
    if (!RolesPermissions.isRestricted(_ctx)) {
      return await Public.getOne(objID, projection, _ctx);
    }

    // the schedule with all its fields (from the cache when it has it): the rules need fields that the answer may not have
    const r = await Public.getOne(objID, {} /*all the fields*/, _ctx);
    if (r.error && r.status !== 404) {
      return r;
    }

    // only one that is allowed for the caller; another one is answered as one that does not exist
    const rIsAllowed = await RolesPermissions.isAllowed(r.value, SchedulesConstants.ServiceName, _ctx);
    if (rIsAllowed.error) {
      return rIsAllowed;
    }
    if (!rIsAllowed.value) {
      const msg = 'Not found';
      return { status: 404, error: { message: msg, error: new Error(msg) } };
    }

    // the fields of the answer, without the values that the caller does not see in them
    const value = CommonUtils.applyProjection(r.value, projection);
    const rAllowed = await RolesPermissions.filterAllowedValues([value], SchedulesConstants.ServiceName, _ctx);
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

    objInfo.type = SchedulesConstants.Type;
    objInfo.status = objInfo.status || SchedulesConstants.Status.Pending; // add default status if not set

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
    await EventsRest.raiseEventForObject(SchedulesConstants.ServiceName, Private.Action.Delete, r.value, r.value, _ctx);

    // raise a notification for removed obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await SchedulesRest.raiseNotification(Private.Notification.Removed, [rnp.value], _ctx);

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
   * notification: the objects referenced by the schedules follow their sources (each source has its own flow)
   * - classes: the referenced classes (the schedules whose class changed are notified)
   * - locations: the referenced locations of the inner schedules
   * - professors, groups, students: where they are referenced (a deleted one is removed)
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
      case ClassesRest.Constants.ServiceName:
        return await Private.onClassesNotification(notification, _ctx);
      case LocationsRest.Constants.ServiceName:
        return await Private.onLocationsNotification(notification, _ctx);
      case ProfessorsRest.Constants.ServiceName:
        return await Private.onProfessorsNotification(notification, _ctx);
      case GroupsRest.Constants.ServiceName:
        return await Private.onGroupsNotification(notification, _ctx);
      case StudentsRest.Constants.ServiceName:
        return await Private.onStudentsNotification(notification, _ctx);
      default:
        console.log(
          `\n${SchedulesConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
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
  Constants: SchedulesConstants,
};
