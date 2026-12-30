/**
 * Students references groups service: what the students do when the groups change
 * it is called by students.references.service.js
 * a student keeps its groups[], with the fields of StudentsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const GroupsRest = require('../rest/groups.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the students of some groups, for a resync: a student gets the groups that it joined, loses the ones that it
   * left, and its older ones are updated
   * groups: [{ id, modifiedCount, ..., students: [{ id }] }] the groups with the ids of all their students
   * readTimestamp: the time just before the groups were read
   * returns { status, value: count of the changes } or { status, error }
   */
  updateStudentsOfGroups: async (groups, readTimestamp, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]

    const referencedGroups = groups.map((group) => ({
      objInfo: CommonUtils.getProjectedObj(group, groupsRef.projection),
      targetsIDs: (group.students || []).map((student) => student.id),
    }));

    // a student that was changed after the groups were read keeps its groups: a notification may have just set them
    // example: the group A was read with john, then john left it: its notification deleted A from john, and A must not
    // be added back
    const filter = { lastModifiedTimestamp: { $not: { $gte: readTimestamp } } };
    return await DbOpsUtils.putManyReferences(config, groupsRef, referencedGroups, _ctx, { filter });
  },

  /**
   * the groups that were deleted are deleted from the students that still have them, for a resync of all the groups
   * job: the job of the work (JobsUtils.startJob)
   * groupsIDs: the ids of all the groups
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedGroups: async (job, groupsIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const haveOtherGroups = { groups: { $elemMatch: { id: { $nin: groupsIDs } } } };
    const filter = { filter: haveOtherGroups, projection: { _id: 0, id: 1, 'groups.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(groupsIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next students that have other groups than these ones
      const rStudents = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rStudents.error) {
        return rStudents;
      }

      if (!rStudents.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other groups: they were deleted, or they were created meanwhile (they are read by their ids)
      const studentsGroupsIDs = ReferencesUtils.getReferencesIDs(rStudents.value, 'groups[]');
      const otherIDs = studentsGroupsIDs.filter((id) => !knownIDs.has(id));
      const rGroups = await Public.onGroupsResync(job, otherIDs, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many students can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * groups notification: a group is in the groups of its students (the students it lists)
   * - added, modified: the group is added to its students (the ones that do not have it yet), removed from the
   *   students that are not in it anymore (a student removed from it keeps its other groups), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the group was deleted): the group is removed from all the students
   * a failure is logged and the next groups are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onGroupsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return StudentsService.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]

    const addedGroups = notification[Private.Notification.Added] || [];
    const modifiedGroups = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next groups are still done)
    for (const group of [...addedGroups, ...modifiedGroups]) {
      const referencedGroup = CommonUtils.getProjectedObj(group, groupsRef.projection);

      // the students of the group (a notification without them changes only where it is referenced)
      if (Array.isArray(group.students)) {
        const groupStudentsIDs = group.students.map((student) => student.id);

        // added to its students
        const rAdd = await DbOpsUtils.addManyReferences(config, groupStudentsIDs, groupsRef, referencedGroup, _ctx);
        if (rAdd.error) {
          console.log(`\n${StudentsConstants.ServiceName}: failed to add the group ${group.id}: ${rAdd.error.message}`);
          failure ??= rAdd;
          continue;
        }

        // removed from the students that are not in it anymore
        const otherStudents = { filter: { id: { $nin: groupStudentsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id: group.id }, _ctx, otherStudents);
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the group ${group.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, groupsRef, referencedGroup, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced group ${group.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted groups
    for (const group of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted group ${group.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id: group.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the group ${group.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * groups resync: update the students of some groups
   * job: the job of the work (JobsUtils.startJob)
   * groupsIDs: the ids of the groups; one that the groups service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onGroupsResync: async (job, groupsIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]
    const projection = { ...groupsRef.projection, 'students.id': 1, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(groupsIDs, StudentsConstants.ResyncGroupsChunkSize);
    for (const ids of chunks) {
      // 1. the groups with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rGroups = await GroupsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rGroups.error) {
        return rGroups;
      }

      // 2. update their students
      const rStudents = await Private.updateStudentsOfGroups(rGroups.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;

      // 3. the groups that were not found were deleted: they are deleted from the students too
      const foundIDs = new Set(rGroups.value.map((group) => group.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      for (const id of deletedIDs) {
        const rDeleted = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id }, _ctx);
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
   * resync the groups of all the students (the regular resync), going through all the groups
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllGroups: async (job, _ctx) => {
    const [, , groupsRef] = StudentsService.getReferences(); // groups[]
    const fields = [...Object.keys(groupsRef.projection), 'students.id'];
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: StudentsConstants.ResyncGroupsChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const groupsIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next 100 groups with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rGroups = await GroupsRest.enumAll(query, iterator, _ctx, options);
      if (rGroups.error) {
        return rGroups;
      }

      if (!rGroups.value.length) {
        break; // these were all
      }

      // 2. update their students
      const rStudents = await Private.updateStudentsOfGroups(rGroups.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;
      rGroups.value.forEach((group) => groupsIDs.push(group.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some students still have groups that were deleted
    const rDeleted = await Private.resyncDeletedGroups(job, groupsIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
