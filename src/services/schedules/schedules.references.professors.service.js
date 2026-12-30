/**
 * Schedules references professors service: what the schedules do when the professors change
 * it is called by schedules.references.service.js
 * a schedule keeps its professors[], with the fields of SchedulesService.getReferences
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
};

module.exports = { ...Public };
