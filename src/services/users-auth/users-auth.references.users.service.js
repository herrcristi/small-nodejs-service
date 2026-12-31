/**
 * Users auth references users service: what the logins do when the users change
 * it is called by users-auth.references.service.js
 * a login keeps only the id of its user (userID), which never changes: the login of a deleted user is removed, with its
 * sessions and emailed links; the other changes of a user change nothing here
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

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
   * delete the logins of some deleted users, and end their sessions and emailed links, for a resync
   * usersIDs: the ids of the deleted users; their emails are not known anymore
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value: count of the deleted logins } or { status, error }
   */
  removeLogins: async (usersIDs, _ctx) => {
    if (!usersIDs.length) {
      return { status: 200, value: 0 };
    }

    // 1. end their sessions and links first: a login that is still there is found again by the next resync
    let failure = null; // the first failure (the next users are still done)
    const endedUsersIDs = [];
    for (const userID of usersIDs) {
      const rEnd = await UsersAuthSessionsService.endAll(userID, _ctx);
      if (rEnd.error) {
        console.log(
          `\n${UsersAuthConstants.ServiceName}: failed to end the sessions of ${userID}: ${rEnd.error.message}`
        );
        failure ??= rEnd;
        continue;
      }
      endedUsersIDs.push(userID);
    }

    // 2. delete their logins
    const config = await UsersAuthService.getConfig(_ctx);
    const rLogins = await UsersAuthService.deleteLoginsOfUsers(config, endedUsersIDs, _ctx);
    if (rLogins.error) {
      console.log(`\n${UsersAuthConstants.ServiceName}: failed to delete the logins: ${rLogins.error.message}`);
      failure ??= rLogins;
    }

    return failure || rLogins;
  },
};

const Public = {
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

  /**
   * users resync: remove the logins of the users that were deleted
   * job: the job of the work (JobsUtils.startJob)
   * usersIDs: the ids of some users; one that the users service does not have was deleted
   * returns { status, value: count of the deleted logins } or { status, error }
   */
  onUsersResync: async (job, usersIDs, _ctx) => {
    // 1. the ones that still exist
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rUsers = await UsersRest.getAllByIDs(usersIDs, { _id: 0, id: 1 }, _ctx, readOptions);
    if (rUsers.error) {
      return rUsers;
    }

    // 2. remove the logins of the other ones
    // example: jane exists -> nothing; emily is not found, her account was deleted -> her login is removed
    const existingIDs = new Set(rUsers.value.map((user) => user.id));
    const deletedIDs = usersIDs.filter((id) => !existingIDs.has(id));
    const rLogins = await Private.removeLogins(deletedIDs, _ctx);
    if (rLogins.error) {
      return rLogins;
    }

    // 3. tell that the work goes on; the job was cancelled: the work stops
    const rJob = await JobsUtils.updateJob(job);
    if (rJob.error) {
      return rJob;
    }

    return rLogins;
  },

  /**
   * resync the users of all the logins (the regular resync); a login is in no school, so only the Portal School does it
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the deleted logins } or { status, error }
   */
  resyncAllUsers: async (job, _ctx) => {
    const config = await UsersAuthService.getConfig(_ctx);
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let deletedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next logins, read before their users: an invitation creates the user first, then its login, so the user
      // of a login that was read exists, or it was deleted
      const rLogins = await UsersAuthService.enumLogins(config, iterator, _ctx, readOptions);
      if (rLogins.error) {
        return rLogins;
      }

      if (!rLogins.value.length) {
        return { status: 200, value: deletedCount }; // these were all
      }

      // 2. remove the ones of the deleted users
      const usersIDs = rLogins.value.map((login) => login.userID);
      const rUsers = await Public.onUsersResync(job, usersIDs, _ctx);
      if (rUsers.error) {
        return rUsers;
      }
      deletedCount += rUsers.value;
    }
  },
};

module.exports = { ...Public };
