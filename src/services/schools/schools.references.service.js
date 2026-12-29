/**
 * Schools references service: what the schools do when the objects of the other services change
 * the schools keep no objects of the other services: nothing is done
 * - notification: another service tells about its changes
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsConstants = require('./schools.constants.js');

const Public = {
  /**
   * notification
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // the schools reference no objects of other services: nothing to do (no subscription)
    console.log(
      `\n${SchoolsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
    );

    return { status: 200, value: false };
  },
};

module.exports = { ...Public };
