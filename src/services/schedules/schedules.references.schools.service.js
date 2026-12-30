/**
 * Schedules references schools service: what the schedules do when the schools change
 * it is called by schedules.references.service.js
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchedulesConstants = require('./schedules.constants.js');
const SchedulesDatabase = require('./schedules.database.js');

const Public = {
  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its schedules: the
   * collection of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection schedules_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${SchedulesConstants.ServiceName}: drop the schedules of the deleted school ${school.id}`);
      const r = await SchedulesDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to drop the schedules of ${school.id}: ${r.error.message}`
        );
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },
};

module.exports = { ...Public };
