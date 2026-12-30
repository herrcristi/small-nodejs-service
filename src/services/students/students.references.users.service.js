/**
 * Students references users service: what the students do when the users change
 * it is called by students.references.service.js
 * a student keeps its user, with the fields of StudentsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is a student again (the role was given again)
  },

  Notification: NotificationsUtils.Constants.Notification,

  /**
   * notify the students that changed (modified): the groups and the schedules reference them
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedStudents: async (config, studentsIDs, _ctx) => {
    if (!studentsIDs.length) {
      return { status: 200, value: [] };
    }

    const projection = { ...config.notifications.projection, _id: 0 };
    // the students were just written by updateMany (no object in its answer): read on the primary
    const rStudents = await DbOpsUtils.getAllByIDs(config, studentsIDs, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rStudents.error) {
      return rStudents;
    }

    console.log(
      `\n${StudentsConstants.ServiceName}: notify the changed students ${JSON.stringify(
        studentsIDs,
        CommonUtils.stringifyList
      )}`
    );
    await StudentsRest.raiseNotification(Private.Notification.Modified, rStudents.value, _ctx);

    return { status: 200, value: studentsIDs };
  },

  /**
   * save the students of the users that have the student role in the school (the users notification: added, modified)
   * - a new student: its record is created, with its referenced user
   * - a student: its referenced user is updated when it is older (see DbOpsUtils.updateManyReferences)
   * - a trace (its role was removed, or its account was deleted): it is a student again (an event) when its user has
   *   the role again and is not pending; a user invited again is pending until its first login: its trace is not
   *   changed until then, and nothing is notified
   * the students whose referenced user changed are notified (the groups and the schedules reference them)
   * users: [ { id, status, ... } ] (as notified by the users service)
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersAddedOrModified: async (users, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [userRef] = config.references; // user

    // the students that exist already
    const usersIDs = users.map((user) => user.id);
    const existingProjection = { _id: 0, id: 1, type: 1, user: 1 }; // the type: the target of the restore event
    // the notification is handled in the request that wrote (a trace relinked by the invite): read the primary
    const rStudents = await DbOpsUtils.getAllByIDs(config, usersIDs, existingProjection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rStudents.error) {
      return rStudents;
    }

    const studentsMap = {};
    for (const student of rStudents.value) {
      studentsMap[student.id] = student;
    }

    const changedStudentsIDs = new Set();
    let failure = null; // the first failure (the next users are still done)
    for (const user of users) {
      const student = studentsMap[user.id];

      // a new student
      if (!student) {
        console.log(`\n${StudentsConstants.ServiceName}: create the student of the user ${user.id}`);
        // the user is the answer of the write that notified it: its reference is filled from it, it is not read again
        const rPost = await StudentsService.post({ id: user.id, classes: [] }, _ctx, user);
        if (rPost.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to create the student of the user ${user.id}: ${rPost.error.message}`
          );
          failure ??= rPost;
        }
        continue;
      }

      // a trace of a user invited again: kept until its first login
      const isTrace = StudentsService.isTrace(student.user);
      if (isTrace && user.status === UsersRest.Constants.Status.Pending) {
        console.log(`\n${StudentsConstants.ServiceName}: the trace ${user.id} is kept until the user logs in`);
        continue;
      }

      // its referenced user (only an older one)
      const referencedUser = CommonUtils.getProjectedObj(user, userRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, userRef, referencedUser, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced user ${user.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedStudentsIDs.add(id));

      // a trace that is a student again
      if (isTrace && rUpdate.ids.includes(student.id)) {
        console.log(`\n${StudentsConstants.ServiceName}: the trace ${user.id} is a student again`);
        const eventObj = { ...student, name: user.name };
        const eventInfo = { status: user.status };
        await EventsRest.raiseEventForObject(
          StudentsConstants.ServiceName,
          Private.Action.Restore,
          eventObj,
          eventInfo,
          _ctx
        );
      }
    }

    // the changed students are notified, also after a failure
    const rNotify = await Private.notifyChangedStudents(config, [...changedStudentsIDs], _ctx);
    return failure || rNotify;
  },
};

const Public = {
  /**
   * users notification, split by school (the schools where the user has, or had, the student role):
   * - added, modified: the students are saved (created when missing, otherwise their status and their referenced user)
   * - roleRemoved (the student role was removed), removed (the account was deleted, or the invitation expired): the
   *   students are kept as traces or deleted, by the setting of the school
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersNotification: async (notification, _ctx) => {
    const studentsNotification = UsersRest.filterNotificationByRole(notification, StudentsConstants.Type, _ctx);
    const schoolsNotifications = UsersRest.convertToTenantNotifications(studentsNotification, _ctx);
    let failure = null; // the first failure (the next schools are still done)

    for (const schoolNotification of schoolsNotifications) {
      const schoolCtx = { ..._ctx, tenantID: schoolNotification.tenantID };
      const usersNotification = schoolNotification.notification;

      // the users with the student role
      const addedUsers = usersNotification[Private.Notification.Added] || [];
      const modifiedUsers = usersNotification[Private.Notification.Modified] || [];
      const users = [...addedUsers, ...modifiedUsers];
      if (users.length) {
        const rSave = await Private.onUsersAddedOrModified(users, schoolCtx);
        if (rSave.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to save the students of the school ${schoolNotification.tenantID}: ${rSave.error.message}`
          );
          failure ??= rSave;
        }
      }

      // the users without the student role: the role was removed (roleRemoved), or the user does not exist anymore
      // (removed); both are kept as traces or deleted, by the setting of the school
      const removedUsers = [
        ...(usersNotification[UsersRest.Constants.Notification.RoleRemoved] || []),
        ...(usersNotification[Private.Notification.Removed] || []),
      ];
      if (removedUsers.length) {
        const rRemove = await StudentsService.removeStudents(removedUsers, schoolCtx);
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the students of the school ${schoolNotification.tenantID}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
        }
      }
    }

    return failure || { status: 200, value: true };
  },
};

module.exports = { ...Public };
