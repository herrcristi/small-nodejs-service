/**
 * Professors references schedules service: what the professors do when the schedules change
 * it is called by professors.references.service.js
 * a professor keeps its schedules[], with the fields of ProfessorsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const SchedulesRest = require('../rest/schedules.rest.js');
const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsService = require('./professors.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the professors of some schedules, for a resync
   * schedules: [{ id, modifiedCount, ..., professors: [{ id }] }] the schedules with the ids of all their professors
   * readTimestamp: the time just before the schedules were read
   * returns { status, value: count of the changes } or { status, error }
   */
  updateProfessorsOfSchedules: async (schedules, readTimestamp, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const [, , schedulesRef] = config.references; // schedules[]

    // a professor gets the schedules that have it in their list, loses the other ones, and its older ones are updated
    const referencedSchedules = schedules.map((schedule) => ({
      objInfo: CommonUtils.getProjectedObj(schedule, schedulesRef.projection),
      targetsIDs: (schedule.professors || []).map((professor) => professor.id),
    }));

    // a professor that was changed after the schedules were read keeps its own: a notification may have just set them
    // example: the schedule A was read with emily, then emily left it: its notification deleted A from emily, and A
    // must not be added back
    const filter = { lastModifiedTimestamp: { $not: { $gte: readTimestamp } } };
    return await DbOpsUtils.putManyReferences(config, schedulesRef, referencedSchedules, _ctx, { filter });
  },

  /**
   * delete the deleted schedules from the professors that still have them, for a resync of all the schedules
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of all the schedules
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedSchedules: async (job, schedulesIDs, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const haveOtherSchedules = { schedules: { $elemMatch: { id: { $nin: schedulesIDs } } } };
    const filter = { filter: haveOtherSchedules, projection: { _id: 0, id: 1, 'schedules.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(schedulesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next professors that have other schedules than these ones
      const rProfessors = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rProfessors.error) {
        return rProfessors;
      }

      if (!rProfessors.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other schedules: they were deleted, or they were created meanwhile (they are read by their ids)
      const professorsSchedulesIDs = ReferencesUtils.getReferencesIDs(rProfessors.value, 'schedules[]');
      const otherIDs = professorsSchedulesIDs.filter((id) => !knownIDs.has(id));
      const rSchedules = await Public.onSchedulesResync(job, otherIDs, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many professors can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * schedules notification: a schedule is in the schedules of its professors (the professors it lists)
   * - added, modified: the schedule is added to its professors (the ones that do not have it yet), removed from the
   *   professors that are not in it anymore (a professor removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the professors
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return ProfessorsService.errorNoTenant(_ctx);
    }

    const config = await ProfessorsService.getConfig(_ctx);
    const [, , schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the professors of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.professors)) {
        const scheduleProfessorsIDs = schedule.professors.map((professor) => professor.id);

        // added to its professors
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleProfessorsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the professors that are not in it anymore
        const otherProfessors = { filter: { id: { $nin: scheduleProfessorsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherProfessors
        );
        if (rRemove.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${ProfessorsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the professors`
      );
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schedules resync: update the professors of some schedules
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of the schedules; one that the schedules service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onSchedulesResync: async (job, schedulesIDs, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const [, , schedulesRef] = config.references; // schedules[]
    const projection = { ...schedulesRef.projection, 'professors.id': 1, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(schedulesIDs, DbOpsUtils.Constants.ChunkSize);
    for (const ids of chunks) {
      // 1. the schedules with the ids of their professors, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      // 2. update their professors
      const rProfessors = await Private.updateProfessorsOfSchedules(rSchedules.value, readTimestamp, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;

      // 3. the schedules that were not found were deleted: they are deleted from the professors too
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
   * resync the schedules of all the professors (the regular resync), going through all the schedules
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllSchedules: async (job, _ctx) => {
    const [, , schedulesRef] = ProfessorsService.getReferences(); // schedules[]
    const fields = [...Object.keys(schedulesRef.projection), 'professors.id'];
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: DbOpsUtils.Constants.ChunkSize, // a schedule has only a few professors
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const schedulesIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules with the ids of their professors, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.enumAll(query, iterator, _ctx, options);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        break; // these were all
      }

      // 2. update their professors
      const rProfessors = await Private.updateProfessorsOfSchedules(rSchedules.value, readTimestamp, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;
      rSchedules.value.forEach((schedule) => schedulesIDs.push(schedule.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some professors still have schedules that were deleted
    const rDeleted = await Private.resyncDeletedSchedules(job, schedulesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
