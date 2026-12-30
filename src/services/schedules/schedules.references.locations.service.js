/**
 * Schedules references locations service: what the schedules do when the locations change
 * it is called by schedules.references.service.js
 * each time of a schedule keeps its location (schedules[].location), with the fields of SchedulesService.getReferences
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
      return SchedulesService.errorNoTenant(_ctx);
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
      const deletedLocation = SchedulesService.getDeletedReference(location, locationsRef); // { id, name, ..., status: 'deleted' }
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
};

module.exports = { ...Public };
