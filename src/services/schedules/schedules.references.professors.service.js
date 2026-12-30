/**
 * Schedules references professors service: what the schedules do when the professors change
 * it is called by schedules.references.service.js
 * a schedule keeps its professors[], with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const ProfessorsRest = require('../rest/professors.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  // a resync keeps the modifiedCount of the schedules: the professors reference them too, and with a higher one the next
  // resync would update these professors again
  ResyncOptions: { keepModifiedCount: true },

  /**
   * update the schedules that have some professors, for a resync
   * professors: [{ id, user, modifiedCount, ... }] the professors, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateSchedulesOfProfessors: async (professors, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, , professorsRef] = config.references; // professors[]
    let changedCount = 0;

    // one professor at a time, like a notification: only the schedules that have an older one are updated
    for (const professor of professors) {
      const referencedProfessor = CommonUtils.getProjectedObj(professor, professorsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(
        config,
        professorsRef,
        referencedProfessor,
        _ctx,
        Private.ResyncOptions
      );
      if (rUpdate.error) {
        return rUpdate;
      }
      changedCount += rUpdate.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * remove some deleted professors from the schedules that have them, for a resync
   * professorsIDs: the ids of the deleted professors
   * returns { status, value: count of the changes } or { status, error }
   */
  removeDeletedProfessors: async (professorsIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, , professorsRef] = config.references; // professors[]
    let changedCount = 0;

    for (const id of professorsIDs) {
      const rRemove = await DbOpsUtils.deleteManyReferences(config, professorsRef, { id }, _ctx, Private.ResyncOptions);
      if (rRemove.error) {
        return rRemove;
      }
      changedCount += rRemove.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * put the new id of the professors that got another one in the schedules that still have the previous one, for a
   * resync
   * a trace gets the id of the user that is invited again (see ProfessorsService.relinkTraces)
   * professorsIDs: ids that the professors service does not have anymore; the ones of deleted professors change nothing
   *   here
   * returns { status, value: count of the changes } or { status, error }
   */
  relinkProfessors: async (professorsIDs, _ctx) => {
    if (!professorsIDs.length) {
      return { status: 200, value: 0 };
    }

    const config = await SchedulesService.getConfig(_ctx);
    const [, , professorsRef] = config.references; // professors[]

    // 1. the professors that had one of these ids (string(): an id that has only digits is not compared as a number)
    // example: previousID=string(old1),string(old2)&projection=id,user,previousID
    const previousIDs = professorsIDs.map((id) => `string(${encodeURIComponent(id)})`);
    const fields = [...Object.keys(professorsRef.projection), 'previousID'];
    const query = `previousID=${previousIDs.join(',')}&projection=${fields.join(',')}`;
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rProfessors = await ProfessorsRest.getAll(query, _ctx, readOptions);
    if (rProfessors.error) {
      return rProfessors;
    }

    // 2. the schedules get the new id
    // example: jane was invited again, before: [{ id: 'old1', user: { ... } }], after: [{ id: 'jane', user: { ... } }]
    for (const { id, previousID } of rProfessors.value) {
      const rID = await DbOpsUtils.updateManyReferencesID(
        config,
        professorsRef,
        previousID,
        id,
        _ctx,
        Private.ResyncOptions
      );
      if (rID.error) {
        return rID;
      }
    }

    // 3. then the other fields of these professors, as they are now
    return await Private.updateSchedulesOfProfessors(rProfessors.value, _ctx);
  },
};

const Public = {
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
      return SchedulesService.errorNoTenant(_ctx);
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
   * professors resync: update the schedules that have some professors
   * job: the job of the work (JobsUtils.startJob)
   * professorsIDs: the ids of the professors; one that the professors service does not have was deleted, or it has
   *   another id now
   * returns { status, value: count of the changes } or { status, error }
   */
  onProfessorsResync: async (job, professorsIDs, _ctx) => {
    const [, , professorsRef] = SchedulesService.getReferences(); // professors[]
    const projection = { ...professorsRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(professorsIDs, SchedulesConstants.ResyncProfessorsChunkSize);
    for (const ids of chunks) {
      // 1. the professors, as they are now
      const rProfessors = await ProfessorsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rProfessors.error) {
        return rProfessors;
      }

      // 2. update the schedules that have them
      const rSchedules = await Private.updateSchedulesOfProfessors(rProfessors.value, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;

      // 3. the professors that were not found: some of them have another id now, the schedules get it
      const foundIDs = new Set(rProfessors.value.map((professor) => professor.id));
      const notFoundIDs = ids.filter((id) => !foundIDs.has(id));
      const rRelinked = await Private.relinkProfessors(notFoundIDs, _ctx);
      if (rRelinked.error) {
        return rRelinked;
      }
      changedCount += rRelinked.value;

      // 4. the other ones were deleted: the schedules lose them (none has the ids of step 3 anymore)
      const rDeleted = await Private.removeDeletedProfessors(notFoundIDs, _ctx);
      if (rDeleted.error) {
        return rDeleted;
      }
      changedCount += rDeleted.value;

      // 5. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the professors of all the schedules (the regular resync), going through all the schedules
   * only the professors that a schedule has are read
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllProfessors: async (job, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const filter = { filter: {}, projection: { _id: 0, id: 1, 'professors.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const doneIDs = new Set(); // many schedules can have the same professor: it is done once
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules, with the ids of their professors
      const rSchedules = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. update the schedules of these professors; a deleted one is found here too, some schedules still have it
      const schedulesProfessorsIDs = ReferencesUtils.getReferencesIDs(rSchedules.value, 'professors[]');
      const nextIDs = schedulesProfessorsIDs.filter((id) => !doneIDs.has(id));
      const rProfessors = await Public.onProfessorsResync(job, nextIDs, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;
      nextIDs.forEach((id) => doneIDs.add(id));
    }
  },
};

module.exports = { ...Public };
