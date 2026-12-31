/**
 * Students references schedules service: what the students do when the schedules change
 * it is called by students.references.service.js
 * a student keeps its schedules[], with the fields of StudentsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const SchedulesRest = require('../rest/schedules.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the students of some schedules, for a resync
   * job: the job of the work (JobsUtils.startJob)
   * schedules: [{ id, modifiedCount, ..., students: [{ id }] }] the schedules with the ids of all their students
   * readTimestamp: the time just before the schedules were read
   * returns { status, value: count of the changes } or { status, error }
   */
  updateStudentsOfSchedules: async (job, schedules, readTimestamp, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , , schedulesRef] = config.references; // schedules[]

    // a student gets the schedules that have it in their list, loses the other ones, and its older ones are updated
    const referencedSchedules = schedules.map((schedule) => ({
      objInfo: CommonUtils.getProjectedObj(schedule, schedulesRef.projection),
      targetsIDs: (schedule.students || []).map((student) => student.id),
    }));

    // a student that was changed after the schedules were read keeps its own: a notification may have just set them
    // example: the schedule A was read with john, then john left it: its notification deleted A from john, and A
    // must not be added back
    const filter = { lastModifiedTimestamp: { $not: { $gte: readTimestamp } } };

    // the schedules that have 10,000 students together are updated in one database call
    const chunks = ReferencesUtils.getChunksByTargets(referencedSchedules, StudentsConstants.ResyncStudentsChunkSize);
    let changedCount = 0;
    for (const chunkSchedules of chunks) {
      // 1. update their students
      const rStudents = await DbOpsUtils.putManyReferences(config, schedulesRef, chunkSchedules, _ctx, { filter });
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;

      // 2. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * delete the deleted schedules from the students that still have them, for a resync of all the schedules
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of all the schedules
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedSchedules: async (job, schedulesIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const haveOtherSchedules = { schedules: { $elemMatch: { id: { $nin: schedulesIDs } } } };
    const filter = { filter: haveOtherSchedules, projection: { _id: 0, id: 1, 'schedules.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(schedulesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next students that have other schedules than these ones
      const rStudents = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rStudents.error) {
        return rStudents;
      }

      if (!rStudents.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other schedules: they were deleted, or they were created meanwhile (they are read by their ids)
      const studentsSchedulesIDs = ReferencesUtils.getReferencesIDs(rStudents.value, 'schedules[]');
      const otherIDs = studentsSchedulesIDs.filter((id) => !knownIDs.has(id));
      const rSchedules = await Public.onSchedulesResync(job, otherIDs, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many students can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * schedules notification: a schedule is in the schedules of its students (the students it lists)
   * - added, modified: the schedule is added to its students (the ones that do not have it yet), removed from the
   *   students that are not in it anymore (a student removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the students
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return StudentsService.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, , , schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the students of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.students)) {
        const scheduleStudentsIDs = schedule.students.map((student) => student.id);

        // added to its students
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleStudentsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the students that are not in it anymore
        const otherStudents = { filter: { id: { $nin: scheduleStudentsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherStudents
        );
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schedules resync: update the students of some schedules
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of the schedules; one that the schedules service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onSchedulesResync: async (job, schedulesIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , , schedulesRef] = config.references; // schedules[]
    const projection = { ...schedulesRef.projection, 'students.id': 1, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(schedulesIDs, StudentsConstants.ResyncSchedulesChunkSize);
    for (const ids of chunks) {
      // 1. the schedules with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      // 2. update their students
      const rStudents = await Private.updateStudentsOfSchedules(job, rSchedules.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;

      // 3. the schedules that were not found were deleted: they are deleted from the students too
      const foundIDs = new Set(rSchedules.value.map((schedule) => schedule.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      for (const id of deletedIDs) {
        const rDeleted = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id }, _ctx);
        if (rDeleted.error) {
          return rDeleted;
        }
        changedCount += rDeleted.value;
      }

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the schedules of all the students (the regular resync), going through all the schedules
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllSchedules: async (job, _ctx) => {
    const [, , , schedulesRef] = StudentsService.getReferences(); // schedules[]
    const fields = [...Object.keys(schedulesRef.projection), 'students.id'];
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: StudentsConstants.ResyncSchedulesChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const schedulesIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.enumAll(query, iterator, _ctx, options);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        break; // these were all
      }

      // 2. update their students (it stops when the job was cancelled)
      const rStudents = await Private.updateStudentsOfSchedules(job, rSchedules.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;
      rSchedules.value.forEach((schedule) => schedulesIDs.push(schedule.id));
    }

    // 3. some students still have schedules that were deleted
    const rDeleted = await Private.resyncDeletedSchedules(job, schedulesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
