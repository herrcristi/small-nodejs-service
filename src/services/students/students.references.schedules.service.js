/**
 * Students references schedules service: what the students do when the schedules change
 * it is called by students.references.service.js
 * a student keeps its schedules[], with the fields of StudentsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,
};

const Public = {
  /**
   * schedules notification: a schedule is in the schedules of its students (the students it lists)
   * - added, modified: the schedule is added to its students (the ones that do not have it yet), removed from the
   *   students that are not in it anymore (a student removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the students
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return StudentsService.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, , , schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the students of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.students)) {
        const scheduleStudentsIDs = schedule.students.map((student) => student.id);

        // added to its students
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleStudentsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the students that are not in it anymore
        const otherStudents = { filter: { id: { $nin: scheduleStudentsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherStudents
        );
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },
};

module.exports = { ...Public };
