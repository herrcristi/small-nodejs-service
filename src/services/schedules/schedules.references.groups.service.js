/**
 * Schedules references groups service: what the schedules do when the groups change
 * it is called by schedules.references.service.js
 * a schedule keeps its groups[], with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,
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
};

module.exports = { ...Public };
