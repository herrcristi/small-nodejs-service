/**
 * Groups references students service: what the groups do when the students change
 * it is called by groups.references.service.js
 * a group keeps its students[], with the fields of GroupsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const StudentsRest = require('../rest/students.rest.js');
const GroupsConstants = require('./groups.constants.js');
const GroupsService = require('./groups.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  // a resync keeps the modifiedCount of the groups: the students reference them too, and with a higher one the next
  // resync would update these students again
  ResyncOptions: { keepModifiedCount: true },

  /**
   * update the groups that have some students, for a resync
   * students: [{ id, user, modifiedCount, ... }] the students, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateGroupsOfStudents: async (students, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const [studentsRef] = config.references; // students[]

    // all of them in one call: only the groups that have an older one are updated
    const referencedStudents = students.map((student) => ({
      objInfo: CommonUtils.getProjectedObj(student, studentsRef.projection),
    }));
    return await DbOpsUtils.putManyReferences(config, studentsRef, referencedStudents, _ctx);
  },

  /**
   * remove some deleted students from the groups that have them, for a resync
   * studentsIDs: the ids of the deleted students
   * returns { status, value: count of the changes } or { status, error }
   */
  removeDeletedStudents: async (studentsIDs, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const [studentsRef] = config.references; // students[]
    let changedCount = 0;

    for (const id of studentsIDs) {
      const rRemove = await DbOpsUtils.deleteManyReferences(config, studentsRef, { id }, _ctx, Private.ResyncOptions);
      if (rRemove.error) {
        return rRemove;
      }
      changedCount += rRemove.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * put the new id of the students that got another one in the groups that still have the previous one, for a
   * resync
   * a trace gets the id of the user that is invited again (see StudentsService.relinkTraces)
   * studentsIDs: ids that the students service does not have anymore; the ones of deleted students change nothing here
   * returns { status, value: count of the changes } or { status, error }
   */
  relinkStudents: async (studentsIDs, _ctx) => {
    if (!studentsIDs.length) {
      return { status: 200, value: 0 };
    }

    const config = await GroupsService.getConfig(_ctx);
    const [studentsRef] = config.references; // students[]

    // 1. the students that had one of these ids (string(): an id that has only digits is not compared as a number)
    // example: previousID=string(old1),string(old2)&projection=id,user,previousID
    const previousIDs = studentsIDs.map((id) => `string(${encodeURIComponent(id)})`);
    const fields = [...Object.keys(studentsRef.projection), 'previousID'];
    const query = `previousID=${previousIDs.join(',')}&projection=${fields.join(',')}`;
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rStudents = await StudentsRest.getAll(query, _ctx, readOptions);
    if (rStudents.error) {
      return rStudents;
    }

    // 2. the groups get the new id
    // example: jane was invited again, before: [{ id: 'old1', user: { ... } }], after: [{ id: 'jane', user: { ... } }]
    for (const { id, previousID } of rStudents.value) {
      const rID = await DbOpsUtils.updateManyReferencesID(
        config,
        studentsRef,
        previousID,
        id,
        _ctx,
        Private.ResyncOptions
      );
      if (rID.error) {
        return rID;
      }
    }

    // 3. then the other fields of these students, as they are now
    return await Private.updateGroupsOfStudents(rStudents.value, _ctx);
  },
};

const Public = {
  /**
   * students notification: the students referenced by the groups (students[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the student was deleted): it is removed from the groups
   * (a student is put in a group by the edit of the group, not by a notification)
   * nothing is notified (the other services do not keep the students of the groups)
   * a failure is logged and the next students are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onStudentsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return GroupsService.errorNoTenant(_ctx);
    }

    const config = await GroupsService.getConfig(_ctx);
    const [studentsRef] = config.references; // students[]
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

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the student ${student.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedGroupsIDs] };
  },

  /**
   * students resync: update the groups that have some students
   * job: the job of the work (JobsUtils.startJob)
   * studentsIDs: the ids of the students; one that the students service does not have was deleted, or it has another
   *   id now
   * returns { status, value: count of the changes } or { status, error }
   */
  onStudentsResync: async (job, studentsIDs, _ctx) => {
    const [studentsRef] = GroupsService.getReferences(); // students[]
    const projection = { ...studentsRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(studentsIDs, GroupsConstants.ResyncStudentsChunkSize);
    for (const ids of chunks) {
      // 1. the students, as they are now
      const rStudents = await StudentsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rStudents.error) {
        return rStudents;
      }

      // 2. update the groups that have them
      const rGroups = await Private.updateGroupsOfStudents(rStudents.value, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;

      // 3. the students that were not found: some of them have another id now, the groups get it
      const foundIDs = new Set(rStudents.value.map((student) => student.id));
      const notFoundIDs = ids.filter((id) => !foundIDs.has(id));
      const rRelinked = await Private.relinkStudents(notFoundIDs, _ctx);
      if (rRelinked.error) {
        return rRelinked;
      }
      changedCount += rRelinked.value;

      // 4. the other ones were deleted: the groups lose them (none has the ids of step 3 anymore)
      const rDeleted = await Private.removeDeletedStudents(notFoundIDs, _ctx);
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
   * resync the students of all the groups (the regular resync), going through all the groups
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllStudents: async (job, _ctx) => {
    const config = await GroupsService.getConfig(_ctx);
    const filter = { filter: {}, projection: { _id: 0, id: 1, 'students.id': 1 } };
    const options = {
      chunkSize: GroupsConstants.ResyncGroupsChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const doneIDs = new Set(); // many groups can have the same student: it is done once
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next groups, with the ids of their students
      const rGroups = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, options);
      if (rGroups.error) {
        return rGroups;
      }

      if (!rGroups.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. update the groups of these students; a deleted one is found here too, some groups still have it
      const groupsStudentsIDs = ReferencesUtils.getReferencesIDs(rGroups.value, 'students[]');
      const nextIDs = groupsStudentsIDs.filter((id) => !doneIDs.has(id));
      const rStudents = await Public.onStudentsResync(job, nextIDs, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;
      nextIDs.forEach((id) => doneIDs.add(id));
    }
  },
};

module.exports = { ...Public };
