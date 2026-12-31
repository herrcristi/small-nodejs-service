/**
 * Groups references schedules service: what the groups do when the schedules change
 * it is called by groups.references.service.js
 * a group keeps its schedules[], with the fields of GroupsService.getReferences
 * the students keep their groups with these schedules, so the students of the changed groups are updated after it
 * example: the schedule algebra has the group chess, and its name is changed
 * 1. the schedules service notifies the groups service, which updates algebra in the schedules of chess
 * 2. the groups service gives chess to the resync service, which calls the students service
 * 3. the students service updates chess, with its schedules, in the groups of its students
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const ResyncRest = require('../rest/resync.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const GroupsConstants = require('./groups.constants.js');
const GroupsService = require('./groups.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the students of the groups whose schedules changed: the resync service calls the students service
   * a group can have very many students, so they are not updated in the request that changed the schedule
   * groupsIDs: the ids of the changed groups
   * when the resync service can not be called it is only logged: the schedules of the groups are right, and the regular
   * resync of the school updates the students
   */
  resyncStudentsOfGroups: async (groupsIDs, _ctx) => {
    if (!groupsIDs.length) {
      return;
    }

    const logIDs = JSON.stringify(groupsIDs, CommonUtils.stringifyList);
    console.log(`\n${GroupsConstants.ServiceName}: resync the students of the changed groups ${logIDs}`);

    const subscribers = [{ serviceName: StudentsRest.Constants.ServiceName }];
    const groups = groupsIDs.map((id) => ({ id }));
    const rResync = await ResyncRest.startResync(GroupsConstants.ServiceName, subscribers, groups, _ctx);
    if (rResync.error) {
      console.log(
        `\n${GroupsConstants.ServiceName}: the students of ${logIDs} are updated only by the regular resync: ${rResync.error.message}`
      );
    }
  },

  /**
   * update the groups of some schedules, for a resync, then the students of the changed groups
   * schedules: [{ id, modifiedCount, ..., groups: [{ id }] }] the schedules with the ids of all their groups
   * readTimestamp: the time just before the schedules were read
   * returns { status, value: count of the changes } or { status, error }
   */
  updateGroupsOfSchedules: async (schedules, readTimestamp, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const [, schedulesRef] = config.references; // schedules[]

    // a group gets the schedules that have it in their list, loses the other ones, and its older ones are updated
    const referencedSchedules = schedules.map((schedule) => ({
      objInfo: CommonUtils.getProjectedObj(schedule, schedulesRef.projection),
      targetsIDs: (schedule.groups || []).map((group) => group.id),
    }));

    // a group that was changed after the schedules were read keeps its own: a notification may have just set them
    // example: the schedule A was read with the group chess, then chess left it: its notification deleted A from chess,
    // and A must not be added back
    // the changed groups get a higher modifiedCount: the students see that these groups changed
    const options = {
      filter: { lastModifiedTimestamp: { $not: { $gte: readTimestamp } } },
      increaseModifiedCount: true,
    };
    const rGroups = await DbOpsUtils.putManyReferences(config, schedulesRef, referencedSchedules, _ctx, options);
    if (rGroups.error) {
      return rGroups;
    }

    await Private.resyncStudentsOfGroups(rGroups.ids, _ctx);

    return rGroups;
  },

  /**
   * remove some deleted schedules from the groups that have them, for a resync, then update the students of these groups
   * schedulesIDs: the ids of the deleted schedules
   * returns { status, value: count of the changes } or { status, error }
   */
  removeDeletedSchedules: async (schedulesIDs, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const [, schedulesRef] = config.references; // schedules[]
    const changedGroupsIDs = new Set();
    let failure = null;
    let changedCount = 0;

    for (const id of schedulesIDs) {
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id }, _ctx);
      if (rRemove.error) {
        failure = rRemove;
        break;
      }
      changedCount += rRemove.value;
      rRemove.ids.forEach((groupID) => changedGroupsIDs.add(groupID));
    }

    // also after a failure: the next try does not find the groups that were already changed
    await Private.resyncStudentsOfGroups([...changedGroupsIDs], _ctx);

    return failure || { status: 200, value: changedCount };
  },

  /**
   * delete the deleted schedules from the groups that still have them, for a resync of all the schedules
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of all the schedules
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedSchedules: async (job, schedulesIDs, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const haveOtherSchedules = { schedules: { $elemMatch: { id: { $nin: schedulesIDs } } } };
    const filter = { filter: haveOtherSchedules, projection: { _id: 0, id: 1, 'schedules.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(schedulesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next groups that have other schedules than these ones
      const rGroups = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rGroups.error) {
        return rGroups;
      }

      if (!rGroups.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other schedules: they were deleted, or they were created meanwhile (they are read by their ids)
      const groupsSchedulesIDs = ReferencesUtils.getReferencesIDs(rGroups.value, 'schedules[]');
      const otherIDs = groupsSchedulesIDs.filter((id) => !knownIDs.has(id));
      const rSchedules = await Public.onSchedulesResync(job, otherIDs, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many groups can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * schedules notification: a schedule is in the schedules of its groups (the groups it lists)
   * - added, modified: the schedule is added to its groups (the ones that do not have it yet), removed from the
   *   groups that are not in it anymore (a group removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the groups
   * then the students of the changed groups are updated by the resync service
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return GroupsService.errorNoTenant(_ctx);
    }

    const config = await GroupsService.getConfig(_ctx);
    const [, schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    const changedGroupsIDs = new Set();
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
        if (rAdd.value) {
          scheduleGroupsIDs.forEach((id) => changedGroupsIDs.add(id));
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
        rRemove.ids.forEach((id) => changedGroupsIDs.add(id));
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedGroupsIDs.add(id));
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
        continue;
      }
      rRemove.ids.forEach((id) => changedGroupsIDs.add(id));
    }

    // the students of the changed groups, also after a failure
    await Private.resyncStudentsOfGroups([...changedGroupsIDs], _ctx);

    return failure || { status: 200, value: true };
  },

  /**
   * schedules resync: update the groups of some schedules, then the students of the changed groups
   * job: the job of the work (JobsUtils.startJob)
   * schedulesIDs: the ids of the schedules; one that the schedules service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onSchedulesResync: async (job, schedulesIDs, _ctx) => {
    const [, schedulesRef] = GroupsService.getReferences(); // schedules[]
    const projection = { ...schedulesRef.projection, 'groups.id': 1, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(schedulesIDs, DbOpsUtils.Constants.ChunkSize);
    for (const ids of chunks) {
      // 1. the schedules with the ids of their groups, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      // 2. update their groups
      const rGroups = await Private.updateGroupsOfSchedules(rSchedules.value, readTimestamp, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;

      // 3. the schedules that were not found were deleted: they are deleted from the groups too
      const foundIDs = new Set(rSchedules.value.map((schedule) => schedule.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      const rDeleted = await Private.removeDeletedSchedules(deletedIDs, _ctx);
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
   * resync the schedules of all the groups (the regular resync), going through all the schedules; the students of the
   * changed groups are updated after it
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllSchedules: async (job, _ctx) => {
    const [, schedulesRef] = GroupsService.getReferences(); // schedules[]
    const fields = [...Object.keys(schedulesRef.projection), 'groups.id'];
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: DbOpsUtils.Constants.ChunkSize, // a schedule has only a few groups
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const schedulesIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules with the ids of their groups, as they are now
      const readTimestamp = new Date().toISOString();
      const rSchedules = await SchedulesRest.enumAll(query, iterator, _ctx, options);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        break; // these were all
      }

      // 2. update their groups
      const rGroups = await Private.updateGroupsOfSchedules(rSchedules.value, readTimestamp, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;
      rSchedules.value.forEach((schedule) => schedulesIDs.push(schedule.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some groups still have schedules that were deleted
    const rDeleted = await Private.resyncDeletedSchedules(job, schedulesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
