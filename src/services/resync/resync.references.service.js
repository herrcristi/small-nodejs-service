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

const Public = {
  /**
   * notification: the schools service calls it when a school was deleted: its failed notifications are dropped
   * notification: { serviceName, added?, modified?, removed? }
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value;

    if (notification.serviceName !== SchoolsRest.Constants.ServiceName) {
      console.log(
        `\n${ResyncConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
      );
      return { status: 200, value: false };
    }

    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      const r = await ResyncService.deleteSchool(school.id, _ctx);
      if (r.error) {
        console.log(`\n${ResyncConstants.ServiceName}: failed to drop ${school.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },
};

module.exports = { ...Public };
