/**
 * Schedules references classes service: what the schedules do when the classes change
 * it is called by schedules.references.service.js
 * a schedule keeps its class, with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchedulesRest = require('../rest/schedules.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * notify the schedules that changed (modified): the students, professors and groups keep the class of their schedules
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedSchedules: async (config, schedulesIDs, _ctx) => {
    if (!schedulesIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the schedules were just written by updateMany (no object in its answer): read on the primary
    const rSchedules = await DbOpsUtils.getAllByIDs(config, schedulesIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rSchedules.error) {
      return rSchedules;
    }

    console.log(
      `\n${SchedulesConstants.ServiceName}: notify the changed schedules ${JSON.stringify(
        schedulesIDs,
        CommonUtils.stringifyList
      )}`
    );
    await SchedulesRest.raiseNotification(Private.Notification.Modified, rSchedules.value, _ctx);

    return { status: 200, value: schedulesIDs };
  },
};

const Public = {
  /**
   * classes notification: the classes referenced by the schedules (class)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the schedules keep the referenced class, with the status deleted (they are
   *   notified)
   * (a class is given to a schedule by the edit of the schedule, not by a notification)
   * the schedules whose class changed are notified (the students, professors and groups keep the class of their
   * schedules)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return SchedulesService.errorNoTenant(_ctx);
    }

    const config = await SchedulesService.getConfig(_ctx);
    const [classRef] = config.references; // class
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted classes: the schedules keep them, marked deleted (the schedules that have them are notified)
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: the schedules keep the deleted class ${schoolClass.id}, marked deleted`
      );
      const deletedClass = SchedulesService.getDeletedReference(schoolClass, classRef); // { id, name, ..., status: 'deleted' }
      const rDeleted = await DbOpsUtils.updateManyReferences(config, classRef, deletedClass, _ctx);
      if (rDeleted.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to mark the deleted class ${schoolClass.id}: ${rDeleted.error.message}`
        );
        failure ??= rDeleted;
        continue;
      }
      rDeleted.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the changed schedules are notified, also after a failure
    const rNotify = await Private.notifyChangedSchedules(config, [...changedSchedulesIDs], _ctx);
    return failure || rNotify;
  },
};

module.exports = { ...Public };
