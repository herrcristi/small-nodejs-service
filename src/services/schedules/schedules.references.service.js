/**
 * Schedules references service: what the schedules do when the objects of the other services change
 * a schedule keeps its class, its locations, its professors, its groups and its students
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
 * the references, with the fields that are kept, are in SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const LocationsRest = require('../rest/locations.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');

const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');
const SchedulesDatabase = require('./schedules.database.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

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

    console.log(
      `\n${SchedulesConstants.ServiceName}: notify the changed schedules ${JSON.stringify(
        schedulesIDs,
        CommonUtils.stringifyList
      )}`
    );
    await SchedulesRest.raiseNotification(Private.Notification.Modified, rSchedules.value, _ctx);

    return { status: 200, value: schedulesIDs };
  },

  /**
   * classes notification: the classes referenced by the schedules (class)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the schedules keep the referenced class, with the status deleted (they are
   *   notified)
   * (a class is given to a schedule by the edit of the schedule, not by a notification)
   * the schedules whose class changed are notified (the students, professors and groups keep the class of their
   * schedules)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await SchedulesService.getConfig(_ctx);
    const [classRef] = config.references; // class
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

    const config = await SchedulesService.getConfig(_ctx);
    const [, locationsRef] = config.references; // schedules[].location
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

    const config = await SchedulesService.getConfig(_ctx);
    const [, , professorsRef] = config.references; // professors[]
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

    const config = await SchedulesService.getConfig(_ctx);
    const [, , , groupsRef] = config.references; // groups[]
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

    const config = await SchedulesService.getConfig(_ctx);
    const [, , , , studentsRef] = config.references; // students[]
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
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its schedules: the
   * collection of the school is dropped, its traces too; the other changes of a school change nothing here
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
};

const Public = {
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
   * resync (is internal): the resync service calls it, to update the schedules as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the schedules that reference these objects (their notification was
   *     lost); without them: all the schedules (the regular resync)
   *   previousIDs: the ones of these objects that got another id
   * returns { status: 202, value: { id } } the job, or { status, error }
   * a placeholder: no schedule is updated yet, the job ends with 0 changed objects
   */
  resync: async (resyncInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = NotificationsUtils.getResyncSchema().validate(resyncInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, resyncInfo, _ctx);
    }
    const jobInfo = v.value.job;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. there is no work yet: finish the job
    console.log(`\n${SchedulesConstants.ServiceName}: the resync is not implemented yet, no schedule is updated`);
    await JobsUtils.finishJob(rJob.value, { status: 200, value: 0 });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
