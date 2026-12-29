/**
 * Admins references service: what the admins do when the objects of the other services change
 * an admin keeps its user
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
 * the references, with the fields that are kept, are in AdminsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const AdminsConstants = require('./admins.constants.js');
const AdminsService = require('./admins.service.js');
const AdminsDatabase = require('./admins.database.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is an admin again (the role was given again)
  },

  /**
   * get error response for missing tenant
   */
  errorNoTenant: (_ctx) => {
    const msg = 'Missing tenant';
    console.log(`\nError: ${msg}`);
    return {
      status: 400,
      error: { message: msg, error: new Error(msg) },
    };
  },

  Notification: NotificationsUtils.Constants.Notification,

  /**
   * save the admins of the users that have the admin role in the school (the users notification: added, modified)
   * - a new admin: its record is created, with its referenced user
   * - an admin: its referenced user is updated when it is older (see DbOpsUtils.updateManyReferences)
   * - a trace (its role was removed, or its account was deleted): it is an admin again (an event) when its user has the
   *   role again and is not pending; a user invited again is pending until its first login: its trace is not changed
   *   until then, and nothing is notified
   * nothing is notified (no other service references the admins)
   * users: [ { id, status, ... } ] (as notified by the users service)
   * a failure is logged and the next users are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersAddedOrModified: async (users, _ctx) => {
    const config = await AdminsService.getConfig(_ctx);
    const [userRef] = config.references; // the referenced user (user): the only reference of the admins

    // the admins that exist already
    const usersIDs = users.map((user) => user.id);
    const existingProjection = { _id: 0, id: 1, type: 1, user: 1 }; // the type: the target of the restore event
    // the notification is handled in the request that wrote (a trace relinked by the invite): read the primary
    const rAdmins = await DbOpsUtils.getAllByIDs(config, usersIDs, existingProjection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rAdmins.error) {
      return rAdmins;
    }

    const adminsMap = {};
    for (const admin of rAdmins.value) {
      adminsMap[admin.id] = admin;
    }

    const changedAdminsIDs = new Set();
    let failure = null; // the first failure (the next users are still done)
    for (const user of users) {
      const admin = adminsMap[user.id];

      // a new admin
      if (!admin) {
        console.log(`\n${AdminsConstants.ServiceName}: create the admin of the user ${user.id}`);
        // the user is the answer of the write that notified it: its reference is filled from it, it is not read again
        const rPost = await AdminsService.post({ id: user.id }, _ctx, user);
        if (rPost.error) {
          console.log(
            `\n${AdminsConstants.ServiceName}: failed to create the admin of the user ${user.id}: ${rPost.error.message}`
          );
          failure ??= rPost;
        }
        continue;
      }

      // a trace of a user invited again: kept until its first login
      const isTrace = AdminsService.isTrace(admin.user);
      if (isTrace && user.status === UsersRest.Constants.Status.Pending) {
        console.log(`\n${AdminsConstants.ServiceName}: the trace ${user.id} is kept until the user logs in`);
        continue;
      }

      // its referenced user (only an older one)
      const referencedUser = CommonUtils.getProjectedObj(user, userRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, userRef, referencedUser, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${AdminsConstants.ServiceName}: failed to update the referenced user ${user.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedAdminsIDs.add(id));

      // a trace that is an admin again
      if (isTrace && rUpdate.ids.includes(admin.id)) {
        console.log(`\n${AdminsConstants.ServiceName}: the trace ${user.id} is an admin again`);
        const eventObj = { ...admin, name: user.name };
        const eventInfo = { status: user.status };
        await EventsRest.raiseEventForObject(
          AdminsConstants.ServiceName,
          Private.Action.Restore,
          eventObj,
          eventInfo,
          _ctx
        );
      }
    }

    return failure || { status: 200, value: [...changedAdminsIDs] };
  },

  /**
   * users notification, split by school (the schools where the user has, or had, the admin role):
   * - added, modified: the admins are saved (created when missing, otherwise their status and their referenced user)
   * - roleRemoved (the admin role was removed), removed (the account was deleted, or the invitation expired): the
   *   admins are kept as traces or deleted, by the setting of the school
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onUsersNotification: async (notification, _ctx) => {
    const adminsNotification = UsersRest.filterNotificationByRole(notification, AdminsConstants.Type, _ctx);
    const schoolsNotifications = UsersRest.convertToTenantNotifications(adminsNotification, _ctx);
    let failure = null; // the first failure (the next schools are still done)

    for (const schoolNotification of schoolsNotifications) {
      const schoolCtx = { ..._ctx, tenantID: schoolNotification.tenantID };
      const usersNotification = schoolNotification.notification;

      // the users with the admin role
      const addedUsers = usersNotification[Private.Notification.Added] || [];
      const modifiedUsers = usersNotification[Private.Notification.Modified] || [];
      const users = [...addedUsers, ...modifiedUsers];
      if (users.length) {
        const rSave = await Private.onUsersAddedOrModified(users, schoolCtx);
        if (rSave.error) {
          console.log(
            `\n${AdminsConstants.ServiceName}: failed to save the admins of the school ${schoolNotification.tenantID}: ${rSave.error.message}`
          );
          failure ??= rSave;
        }
      }

      // the users without the admin role: the role was removed (roleRemoved), or the user does not exist anymore
      // (removed); both are kept as traces or deleted, by the setting of the school
      const removedUsers = [
        ...(usersNotification[UsersRest.Constants.Notification.RoleRemoved] || []),
        ...(usersNotification[Private.Notification.Removed] || []),
      ];
      if (removedUsers.length) {
        const rRemove = await AdminsService.removeAdmins(removedUsers, schoolCtx);
        if (rRemove.error) {
          console.log(
            `\n${AdminsConstants.ServiceName}: failed to remove the admins of the school ${schoolNotification.tenantID}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
        }
      }
    }

    return failure || { status: 200, value: true };
  },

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

const Public = {
  /**
   * notification: the objects referenced by the admins follow their sources (each source has its own flow)
   * - users: the admins of the users with the admin role (created, status, referenced user), kept as traces or deleted
   *   when the role is removed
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
      case UsersRest.Constants.ServiceName:
        return await Private.onUsersNotification(notification, _ctx);
      default:
        console.log(
          `\n${AdminsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * resync (is internal): the resync service calls it, to update the admins as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the admins that reference these objects (their notification was lost);
   *     without them: all the admins (the regular resync)
   * returns { status: 202, value: { id } } the job, or { status, error }
   * a placeholder: no admin is updated yet, the job ends with 0 changed objects
   */
  resync: async (resyncInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = NotificationsUtils.getResyncSchema().validate(resyncInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, resyncInfo, _ctx);
    }
    const jobInfo = v.value.job;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. there is no work yet: finish the job
    console.log(`\n${AdminsConstants.ServiceName}: the resync is not implemented yet, no admin is updated`);
    await JobsUtils.finishJob(rJob.value, { status: 200, value: 0 });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
