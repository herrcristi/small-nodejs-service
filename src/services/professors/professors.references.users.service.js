/**
 * Professors references users service: what the professors do when the users change
 * it is called by professors.references.service.js
 * a professor keeps its user, with the fields of ProfessorsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsService = require('./professors.service.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is a professor again (the role was given again)
  },

  Notification: NotificationsUtils.Constants.Notification,

  /**
   * notify the professors that changed (modified): the schedules reference them
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedProfessors: async (config, professorsIDs, _ctx) => {
    if (!professorsIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the professors were just written by updateMany (no object in its answer): read on the primary
    const rProfessors = await DbOpsUtils.getAllByIDs(config, professorsIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rProfessors.error) {
      return rProfessors;
    }

    console.log(
      `\n${ProfessorsConstants.ServiceName}: notify the changed professors ${JSON.stringify(
        professorsIDs,
        CommonUtils.stringifyList
      )}`
    );
    await ProfessorsRest.raiseNotification(Private.Notification.Modified, rProfessors.value, _ctx);

    return { status: 200, value: professorsIDs };
  },

  /**
   * save the professors of the users that have the professor role in the school (the users notification: added,
   * modified)
   * - a new professor: its record is created, with its referenced user
   * - a professor: its referenced user is updated when it is older (see DbOpsUtils.updateManyReferences)
   * - a trace (its role was removed, or its account was deleted): it is a professor again (an event) when its user has
   *   the role again and is not pending; a user invited again is pending until its first login: its trace is not
   *   changed until then, and nothing is notified
   * the professors whose referenced user changed are notified (the groups and the schedules reference them)
   * users: [ { id, status, ... } ] (as notified by the users service)
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersAddedOrModified: async (users, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const [userRef] = config.references; // user

    // the professors that exist already
    const usersIDs = users.map((user) => user.id);
    const existingProjection = { _id: 0, id: 1, type: 1, user: 1 }; // the type: the target of the restore event
    // the notification is handled in the request that wrote (a trace relinked by the invite): read the primary
    const rProfessors = await DbOpsUtils.getAllByIDs(config, usersIDs, existingProjection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rProfessors.error) {
      return rProfessors;
    }

    const professorsMap = {};
    for (const professor of rProfessors.value) {
      professorsMap[professor.id] = professor;
    }

    const changedProfessorsIDs = new Set();
    let failure = null; // the first failure (the next users are still done)
    for (const user of users) {
      const professor = professorsMap[user.id];

      // a new professor
      if (!professor) {
        console.log(`\n${ProfessorsConstants.ServiceName}: create the professor of the user ${user.id}`);
        // the user is the answer of the write that notified it: its reference is filled from it, it is not read again
        const rPost = await ProfessorsService.post({ id: user.id, classes: [] }, _ctx, user);
        if (rPost.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to create the professor of the user ${user.id}: ${rPost.error.message}`
          );
          failure ??= rPost;
        }
        continue;
      }

      // a trace of a user invited again: kept until its first login
      const isTrace = ProfessorsService.isTrace(professor.user);
      if (isTrace && user.status === UsersRest.Constants.Status.Pending) {
        console.log(`\n${ProfessorsConstants.ServiceName}: the trace ${user.id} is kept until the user logs in`);
        continue;
      }

      // its referenced user (only an older one)
      const referencedUser = CommonUtils.getProjectedObj(user, userRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, userRef, referencedUser, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to update the referenced user ${user.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedProfessorsIDs.add(id));

      // a trace that is a professor again
      if (isTrace && rUpdate.ids.includes(professor.id)) {
        console.log(`\n${ProfessorsConstants.ServiceName}: the trace ${user.id} is a professor again`);
        const eventObj = { ...professor, name: user.name };
        const eventInfo = { status: user.status };
        await EventsRest.raiseEventForObject(
          ProfessorsConstants.ServiceName,
          Private.Action.Restore,
          eventObj,
          eventInfo,
          _ctx
        );
      }
    }

    // the changed professors are notified, also after a failure
    const rNotify = await Private.notifyChangedProfessors(config, [...changedProfessorsIDs], _ctx);
    return failure || rNotify;
  },
};

const Public = {
  /**
   * users notification, split by school (the schools where the user has, or had, the professor role):
   * - added, modified: the professors are saved (created when missing, otherwise their status and referenced user)
   * - roleRemoved (the professor role was removed), removed (the account was deleted, or the invitation expired): the
   *   professors are kept as traces or deleted, by the setting of the school
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersNotification: async (notification, _ctx) => {
    const professorsNotification = UsersRest.filterNotificationByRole(notification, ProfessorsConstants.Type, _ctx);
    const schoolsNotifications = UsersRest.convertToTenantNotifications(professorsNotification, _ctx);
    let failure = null; // the first failure (the next schools are still done)

    for (const schoolNotification of schoolsNotifications) {
      const schoolCtx = { ..._ctx, tenantID: schoolNotification.tenantID };
      const usersNotification = schoolNotification.notification;

      // the users with the professor role
      const addedUsers = usersNotification[Private.Notification.Added] || [];
      const modifiedUsers = usersNotification[Private.Notification.Modified] || [];
      const users = [...addedUsers, ...modifiedUsers];
      if (users.length) {
        const rSave = await Private.onUsersAddedOrModified(users, schoolCtx);
        if (rSave.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to save the professors of the school ${schoolNotification.tenantID}: ${rSave.error.message}`
          );
          failure ??= rSave;
        }
      }

      // the users without the professor role: the role was removed (roleRemoved), or the user does not exist anymore
      // (removed); both are kept as traces or deleted, by the setting of the school
      const removedUsers = [
        ...(usersNotification[UsersRest.Constants.Notification.RoleRemoved] || []),
        ...(usersNotification[Private.Notification.Removed] || []),
      ];
      if (removedUsers.length) {
        const rRemove = await ProfessorsService.removeProfessors(removedUsers, schoolCtx);
        if (rRemove.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to remove the professors of the school ${schoolNotification.tenantID}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
        }
      }
    }

    return failure || { status: 200, value: true };
  },
};

module.exports = { ...Public };
