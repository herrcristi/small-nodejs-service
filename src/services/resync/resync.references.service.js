/**
 * Resync references service: what the resync service does when the objects of the other services change
 * the resync service keeps no objects of the other services, but what it saved for a deleted school is removed
 * - notification: another service tells about its changes
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncService = require('./resync.service.js');

const Private = {
  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its saved notifications:
   * the collection of the school is dropped, and its record is deleted; the other changes of a school change nothing
   * here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection resync_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      const r = await ResyncService.deleteSchool(school.id, _ctx);
      if (r.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: failed to drop the notifications of ${school.id}: ${r.error.message}`
        );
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

    // a school that was deleted: its notifications are removed (the resync references no objects of other services)
    if (notification.serviceName === SchoolsRest.Constants.ServiceName) {
      return await Private.onSchoolsNotification(notification, _ctx);
    }

    console.log(
      `\n${ResyncConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
    );

    return { status: 200, value: false };
  },
};

module.exports = { ...Public };
