/**
 * Admins references schools service: what the admins do when the schools change
 * it is called by admins.references.service.js
 */
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const AdminsConstants = require('./admins.constants.js');
const AdminsDatabase = require('./admins.database.js');

const Public = {
  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its admins: the collection
   * of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection admins_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${AdminsConstants.ServiceName}: drop the admins of the deleted school ${school.id}`);
      const r = await AdminsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(`\n${AdminsConstants.ServiceName}: failed to drop the admins of ${school.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },
};

module.exports = { ...Public };
