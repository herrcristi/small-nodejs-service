/**
 * Groups references students service: what the groups do when the students change
 * it is called by groups.references.service.js
 * a group keeps its students[], with the fields of GroupsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const GroupsRest = require('../rest/groups.rest.js');
const GroupsConstants = require('./groups.constants.js');
const GroupsService = require('./groups.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * notify the groups that changed (modified): the schedules keep the students of their groups
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedGroups: async (config, groupsIDs, _ctx) => {
    if (!groupsIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the groups were just written by updateMany (no object in its answer): read on the primary
    const rGroups = await DbOpsUtils.getAllByIDs(config, groupsIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rGroups.error) {
      return rGroups;
    }

    console.log(
      `\n${GroupsConstants.ServiceName}: notify the changed groups ${JSON.stringify(
        groupsIDs,
        CommonUtils.stringifyList
      )}`
    );
    await GroupsRest.raiseNotification(Private.Notification.Modified, rGroups.value, _ctx);

    return { status: 200, value: groupsIDs };
  },
};

const Public = {
  /**
   * students notification: the students referenced by the groups (students[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the student was deleted): it is removed from the groups (and these groups are notified)
   * (a student is put in a group by the edit of the group, not by a notification)
   * the groups whose referenced students changed are notified (the schedules keep the students of their groups)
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
      // the groups that have it (they are notified)
      const rGroups = await DbOpsUtils.getAllByReference(
        config,
        studentsRef,
        student.id,
        { _id: 0, id: 1 },
        _ctx,
        { readPreference: DbOpsUtils.Constants.ReadPrimary } // the notification is handled in the request that wrote: read the primary
      );
      if (rGroups.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the student ${student.id}: ${rGroups.error.message}`
        );
        failure ??= rGroups;
        continue;
      }
      rGroups.value.forEach((item) => changedGroupsIDs.add(item.id));

      const referencedStudent = CommonUtils.getProjectedObj(student, studentsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, studentsRef, referencedStudent, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${GroupsConstants.ServiceName}: failed to remove the student ${student.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    // the changed groups are notified, also after a failure
    const rNotify = await Private.notifyChangedGroups(config, [...changedGroupsIDs], _ctx);
    return failure || rNotify;
  },
};

module.exports = { ...Public };
