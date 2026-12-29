/**
 * Users auth references service: what the logins do when the objects of the other services change
 * the logins keep no objects of the other services, but the login of a deleted user is removed
 * - notification: another service tells about its changes
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const UsersRest = require('../rest/users.rest.js');
const UsersAuthConstants = require('./users-auth.constants.js');
const UsersAuthService = require('./users-auth.service.js');
const UsersAuthSessionsService = require('./users-auth.sessions.service.js'); // the sessions and the emailed links

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * the removed users that do not exist anymore (a user removed because its invitation was not used in time): their
   * login is deleted and all their sessions and emailed links are ended
   * users: [ { id, email } ]
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersRemoved: async (users, _ctx) => {
    const config = await UsersAuthService.getConfig(_ctx);

    let failure = null; // the first failure (the next users are still done)
    for (const user of users) {
      console.log(`${UsersAuthConstants.ServiceName}: the account of ${user.id} was removed, its login is removed`);

      const rLogin = await UsersAuthService.deleteLogin(config, user.email, _ctx);
      if (rLogin.error) {
        console.log(
          `\n${UsersAuthConstants.ServiceName}: failed to delete the login of ${user.id}: ${rLogin.error.message}`
        );
        failure ??= rLogin;
        continue;
      }

      const rEnd = await UsersAuthSessionsService.endAll(user.id, _ctx);
      if (rEnd.error) {
        console.log(
          `\n${UsersAuthConstants.ServiceName}: failed to end the sessions of ${user.id}: ${rEnd.error.message}`
        );
        failure ??= rEnd;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * the users notification: the logins of the removed users are removed (a user removed because its invitation was
   * not used in time; a deleted account was already removed by delete)
   * removed is only for a user that does not exist anymore: the users service deleted it, its notification has the
   * status deleted (the answer of the delete, not read again), which is checked too; a removed role is roleRemoved
   * (the user still exists): its login is kept, so it is not read here
   * returns { status, value } or { status, error }
   */
  onUsersNotification: async (notification, _ctx) => {
    const removedUsers = (notification[Private.Notification.Removed] || []).filter((user) => user.email);

    // the users that do not exist anymore (once each)
    const users = [];
    for (const user of removedUsers) {
      const isDeleted = user.status === UsersRest.Constants.Status.Deleted;
      if (isDeleted && !users.some((item) => item.id === user.id)) {
        users.push(user);
      }
    }

    if (!users.length) {
      return { status: 200, value: false };
    }

    return await Private.onUsersRemoved(users, _ctx);
  },
};

const Public = {
  /**
   * notification
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    switch (notification.serviceName) {
      case UsersRest.Constants.ServiceName:
        return await Private.onUsersNotification(notification, _ctx);
      default:
        console.log(
          `\n${UsersAuthConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },
};

module.exports = { ...Public };
