/**
 * Admins references users service: what the admins do when the users change
 * it is called by admins.references.service.js
 * an admin keeps its user, with the fields of AdminsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const AdminsConstants = require('./admins.constants.js');
const AdminsService = require('./admins.service.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is an admin again (the role was given again)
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
        if (rPost.status === 409) {
          // its notification and a resync create it at the same time
          console.log(`\n${AdminsConstants.ServiceName}: the admin of the user ${user.id} was created meanwhile`);
        } else if (rPost.error) {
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
   * update the admins of some users, for a resync: only the ones that are different from their user, in the same way as
   * the notification of the user does it (with its event)
   * usersIDs: the ids of the users (an admin has the id of its user)
   * returns { status, value: count of the changed admins } or { status, error }
   */
  updateAdminsOfUsers: async (usersIDs, _ctx) => {
    if (!usersIDs.length) {
      return { status: 200, value: 0 };
    }

    const config = await AdminsService.getConfig(_ctx);
    const [userRef] = config.references; // user
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };

    // 1. their admins, then the users with their roles, as they are now
    const rAdmins = await DbOpsUtils.getAllByIDs(config, usersIDs, { _id: 0, id: 1, user: 1 }, _ctx, readOptions);
    if (rAdmins.error) {
      return rAdmins;
    }

    const usersProjection = { ...userRef.projection, 'schools.id': 1, 'schools.roles': 1, _id: 0 };
    const rUsers = await UsersRest.getAllByIDs(usersIDs, usersProjection, _ctx, readOptions);
    if (rUsers.error) {
      return rUsers;
    }

    const admins = new Map(rAdmins.value.map((admin) => [admin.id, admin]));
    const users = new Map(rUsers.value.map((user) => [user.id, user]));

    // 2. compare each admin with its user, only the fields that it keeps
    // the modifiedCount is not compared: a user has a higher one after each change, also of what an admin does not keep
    // (when a school is renamed all its users have a higher one)
    // example:
    //   jane has the role and no admin                 -> changedUsers: her admin is created
    //   john has another name than in his admin        -> changedUsers: his admin is updated
    //   mary does not have the role anymore              -> removedUsers: her admin is kept as a trace, or deleted
    //   emily is not found, her account was deleted      -> removedUsers: the same
    //   david is as in his admin, or he is a trace     -> nothing
    const comparedFields = Object.keys(userRef.projection).filter((field) => field !== 'modifiedCount');
    const changedUsers = [];
    const removedUsers = [];
    for (const id of usersIDs) {
      const user = users.get(id);
      const admin = admins.get(id);
      const isTrace = AdminsService.isTrace(admin?.user);

      const school = user?.schools?.find((item) => item.id === _ctx.tenantID);
      if (!school?.roles?.includes(AdminsConstants.Type)) {
        if (admin && !isTrace) {
          removedUsers.push(user || { id, status: UsersRest.Constants.Status.Deleted });
        }
        continue;
      }

      // a trace of a user invited again: kept until its first login
      if (isTrace && user.status === UsersRest.Constants.Status.Pending) {
        continue;
      }

      const isSame = comparedFields.every((field) => admin?.user?.[field] === user[field]);
      if (!isSame) {
        changedUsers.push(user);
      }
    }

    // 3. create or update their admins
    let failure = null; // the first failure (the next step is still done)
    if (changedUsers.length) {
      const rChanged = await Private.onUsersAddedOrModified(changedUsers, _ctx);
      failure = rChanged.error ? rChanged : null;
    }

    // 4. keep their admins as traces, or delete them
    if (removedUsers.length) {
      const rRemoved = await AdminsService.removeAdmins(removedUsers, _ctx);
      failure ??= rRemoved.error ? rRemoved : null;
    }

    return failure || { status: 200, value: changedUsers.length + removedUsers.length };
  },

  /**
   * create the missing admins, for a resync of all the users: the users that have the admin role in the school and
   * no admin, because the notification that they got the role was lost
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the created admins } or { status, error }
   */
  createMissingAdmins: async (job, _ctx) => {
    const config = await AdminsService.getConfig(_ctx);
    const query = `schools.id=${_ctx.tenantID}&schools.roles=${AdminsConstants.Type}&projection=id`;
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const options = { chunkSize: AdminsConstants.ResyncUsersChunkSize, ...readOptions };
    let createdCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next users of the school that have the role (also the ones that have it only in another school)
      const rUsers = await UsersRest.enumAll(query, iterator, _ctx, options);
      if (rUsers.error) {
        return rUsers;
      }

      if (!rUsers.value.length) {
        return { status: 200, value: createdCount }; // these were all
      }

      // 2. the ones without an admin
      const usersIDs = rUsers.value.map((user) => user.id);
      const rAdmins = await DbOpsUtils.getAllByIDs(config, usersIDs, { _id: 0, id: 1 }, _ctx, readOptions);
      if (rAdmins.error) {
        return rAdmins;
      }

      const adminsIDs = new Set(rAdmins.value.map((admin) => admin.id));
      const missingIDs = usersIDs.filter((id) => !adminsIDs.has(id));

      // 3. create their admins, when they have the role in this school
      const rCreated = await Private.updateAdminsOfUsers(missingIDs, _ctx);
      if (rCreated.error) {
        return rCreated;
      }
      createdCount += rCreated.value;

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }
  },
};

const Public = {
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
   * users resync: update the admins of some users
   * job: the job of the work (JobsUtils.startJob)
   * usersIDs: the ids of the users; one that the users service does not have was deleted
   * returns { status, value: count of the changed admins } or { status, error }
   */
  onUsersResync: async (job, usersIDs, _ctx) => {
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(usersIDs, AdminsConstants.ResyncUsersChunkSize);
    for (const ids of chunks) {
      // 1. update their admins
      const rAdmins = await Private.updateAdminsOfUsers(ids, _ctx);
      if (rAdmins.error) {
        return rAdmins;
      }
      changedCount += rAdmins.value;

      // 2. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the users of all the admins (the regular resync), going through all the admins, then through all the users
   * that have the admin role
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changed admins } or { status, error }
   */
  resyncAllUsers: async (job, _ctx) => {
    const config = await AdminsService.getConfig(_ctx);
    const filter = { filter: {}, projection: { _id: 0, id: 1 } };
    const options = {
      chunkSize: AdminsConstants.ResyncUsersChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next admins
      const rAdmins = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, options);
      if (rAdmins.error) {
        return rAdmins;
      }

      if (!rAdmins.value.length) {
        break; // these were all
      }

      // 2. update the ones that are different from their user
      const usersIDs = rAdmins.value.map((admin) => admin.id);
      const rUsers = await Public.onUsersResync(job, usersIDs, _ctx);
      if (rUsers.error) {
        return rUsers;
      }
      changedCount += rUsers.value;
    }

    // 3. some users still have no admin
    const rCreated = await Private.createMissingAdmins(job, _ctx);
    if (rCreated.error) {
      return rCreated;
    }

    return { status: 200, value: changedCount + rCreated.value };
  },
};

module.exports = { ...Public };
