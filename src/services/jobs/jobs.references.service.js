/**
 * Jobs references service: what the jobs do when the objects of the other services change
 * the jobs keep no objects of the other services, but the ones of a deleted school are removed
 * - notification: another service tells about its changes
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const JobsConstants = require('./jobs.constants.js');
const JobsDatabase = require('./jobs.database.js');

const Private = {
  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its jobs: the collections of
   * the school are dropped; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> jobs_school1 and jobs-inner_school1 are dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${JobsConstants.ServiceName}: drop the jobs of the deleted school ${school.id}`);
      const r = await JobsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(`\n${JobsConstants.ServiceName}: failed to drop the jobs of ${school.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },
};

const Public = {
  /**
   * notification
   * notification: { serviceName, added: [ { id, ... } ], removed, modified  }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // a school that was deleted: its jobs are removed (the jobs reference no objects of other services)
    if (notification.serviceName === SchoolsRest.Constants.ServiceName) {
      return await Private.onSchoolsNotification(notification, _ctx);
    }

    console.log(
      `\n${JobsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
    );

    return { status: 200, value: false };
  },
};

module.exports = { ...Public };
