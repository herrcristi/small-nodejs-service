/**
 * Users references service: what the users do when the objects of the other services change
 * the users keep their schools (the memberships)
 * - notification: another service tells about its changes
 * the references, with the fields that are kept, are in UsersService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const UsersConstants = require('./users.constants.js');
const UsersService = require('./users.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * schools notification: the schools referenced by the users (schools[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the school was deleted): the users invited only to it that never logged in (pending) are removed, as
   *   when their invitation is not used in time; the memberships of the school are removed from the other users
   * (a membership is added by an invite or a role, not by a notification)
   * nothing is notified (the memberships are not referenced by other services)
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    const config = await UsersService.getConfig(_ctx);
    const [schoolsRef] = config.references; // the referenced schools (schools[]): the only references of the users
    const changedUsersIDs = new Set();
    let failure = null; // the first failure (the next schools are still done)

    // the modified schools, where they are referenced
    for (const school of notification[Private.Notification.Modified] || []) {
      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schoolsRef, referencedSchool, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to update the referenced school ${school.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedUsersIDs.add(id));
    }

    // the deleted schools
    for (const school of notification[Private.Notification.Removed] || []) {
      // the users invited only to this school, that never logged in: removed with their login and their links
      const rPending = await UsersService.deletePendingOfSchool(config, school.id, _ctx);
      if (rPending.error) {
        failure ??= rPending;
      }

      console.log(`\n${UsersConstants.ServiceName}: remove the deleted school ${school.id} from the users`);

      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schoolsRef, referencedSchool, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to remove the school ${school.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedUsersIDs] };
  },
};

const Public = {
  /**
   * notification: the objects referenced by the users follow their sources (each source has its own flow)
   * - schools: the schools referenced by the memberships of the users (a deleted school: its memberships are removed)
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
      case SchoolsRest.Constants.ServiceName:
        return await Private.onSchoolsNotification(notification, _ctx);
      default:
        console.log(
          `\n${UsersConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },
};

module.exports = { ...Public };
