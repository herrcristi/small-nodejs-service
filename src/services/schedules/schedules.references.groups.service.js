/**
 * Schedules references groups service: what the schedules do when the groups change
 * it is called by schedules.references.service.js
 * a schedule keeps its groups[], with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const GroupsRest = require('../rest/groups.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  // a resync keeps the modifiedCount of the schedules: the groups reference them too, and with a higher one the next
  // resync would update these groups again
  ResyncOptions: { keepModifiedCount: true },

  /**
   * update the schedules that have some groups, for a resync
   * groups: [{ id, name, students, modifiedCount, ... }] the groups, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateSchedulesOfGroups: async (groups, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, , , groupsRef] = config.references; // groups[]
    let changedCount = 0;

    // one group at a time, like a notification: only the schedules that have an older one are updated
    for (const group of groups) {
      const referencedGroup = CommonUtils.getProjectedObj(group, groupsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(
        config,
        groupsRef,
        referencedGroup,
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
   * remove some deleted groups from the schedules that have them, for a resync
   * groupsIDs: the ids of the deleted groups
   * returns { status, value: count of the changes } or { status, error }
   */
  removeDeletedGroups: async (groupsIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, , , groupsRef] = config.references; // groups[]
    let changedCount = 0;

    for (const id of groupsIDs) {
      const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id }, _ctx, Private.ResyncOptions);
      if (rRemove.error) {
        return rRemove;
      }
      changedCount += rRemove.value;
    }

    return { status: 200, value: changedCount };
  },
};

const Public = {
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
      return SchedulesService.errorNoTenant(_ctx);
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
   * groups resync: update the schedules that have some groups
   * job: the job of the work (JobsUtils.startJob)
   * groupsIDs: the ids of the groups; one that the groups service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onGroupsResync: async (job, groupsIDs, _ctx) => {
    const [, , , groupsRef] = SchedulesService.getReferences(); // groups[]
    const projection = { ...groupsRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(groupsIDs, SchedulesConstants.ResyncGroupsChunkSize);
    for (const ids of chunks) {
      // 1. the groups, as they are now
      const rGroups = await GroupsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rGroups.error) {
        return rGroups;
      }

      // 2. update the schedules that have them
      const rSchedules = await Private.updateSchedulesOfGroups(rGroups.value, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;

      // 3. the groups that were not found were deleted: the schedules lose them
      const foundIDs = new Set(rGroups.value.map((group) => group.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      const rDeleted = await Private.removeDeletedGroups(deletedIDs, _ctx);
      if (rDeleted.error) {
        return rDeleted;
      }
      changedCount += rDeleted.value;

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the groups of all the schedules (the regular resync), going through all the schedules
   * only the groups that a schedule has are read, with all their students
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllGroups: async (job, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const filter = { filter: {}, projection: { _id: 0, id: 1, 'groups.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const doneIDs = new Set(); // many schedules can have the same group: it is done once
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules, with the ids of their groups
      const rSchedules = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. update the schedules of these groups; a deleted one is found here too, some schedules still have it
      const schedulesGroupsIDs = ReferencesUtils.getReferencesIDs(rSchedules.value, 'groups[]');
      const nextIDs = schedulesGroupsIDs.filter((id) => !doneIDs.has(id));
      const rGroups = await Public.onGroupsResync(job, nextIDs, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;
      nextIDs.forEach((id) => doneIDs.add(id));
    }
  },
};

module.exports = { ...Public };
