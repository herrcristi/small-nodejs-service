/**
 * Professors references users service: what the professors do when the users change
 * it is called by professors.references.service.js
 * a professor keeps its user, with the fields of ProfessorsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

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
        if (rPost.status === 409) {
          // its notification and a resync create it at the same time
          console.log(
            `\n${ProfessorsConstants.ServiceName}: the professor of the user ${user.id} was created meanwhile`
          );
        } else if (rPost.error) {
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

  /**
   * update the professors of some users, for a resync: only the ones that are different from their user, in the same
   * way as the notification of the user does it (with its event, and the schedules notified)
   * usersIDs: the ids of the users (a professor has the id of its user)
   * returns { status, value: count of the changed professors } or { status, error }
   */
  updateProfessorsOfUsers: async (usersIDs, _ctx) => {
    if (!usersIDs.length) {
      return { status: 200, value: 0 };
    }

    const config = await ProfessorsService.getConfig(_ctx);
    const [userRef] = config.references; // user
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };

    // 1. their professors, then the users with their roles, as they are now
    const rProfessors = await DbOpsUtils.getAllByIDs(config, usersIDs, { _id: 0, id: 1, user: 1 }, _ctx, readOptions);
    if (rProfessors.error) {
      return rProfessors;
    }

    const usersProjection = { ...userRef.projection, 'schools.id': 1, 'schools.roles': 1, _id: 0 };
    const rUsers = await UsersRest.getAllByIDs(usersIDs, usersProjection, _ctx, readOptions);
    if (rUsers.error) {
      return rUsers;
    }

    const professors = new Map(rProfessors.value.map((professor) => [professor.id, professor]));
    const users = new Map(rUsers.value.map((user) => [user.id, user]));

    // 2. compare each professor with its user, only the fields that it keeps
    // the modifiedCount is not compared: a user has a higher one after each change, also of what a professor does not
    // keep (when a school is renamed all its users have a higher one)
    // example:
    //   jane has the role and no professor                 -> changedUsers: her professor is created
    //   john has another name than in his professor        -> changedUsers: his professor is updated
    //   mary does not have the role anymore              -> removedUsers: her professor is kept as a trace, or deleted
    //   emily is not found, her account was deleted      -> removedUsers: the same
    //   david is as in his professor, or he is a trace     -> nothing
    const comparedFields = Object.keys(userRef.projection).filter((field) => field !== 'modifiedCount');
    const changedUsers = [];
    const removedUsers = [];
    for (const id of usersIDs) {
      const user = users.get(id);
      const professor = professors.get(id);
      const isTrace = ProfessorsService.isTrace(professor?.user);

      const school = user?.schools?.find((item) => item.id === _ctx.tenantID);
      if (!school?.roles?.includes(ProfessorsConstants.Type)) {
        if (professor && !isTrace) {
          removedUsers.push(user || { id, status: UsersRest.Constants.Status.Deleted });
        }
        continue;
      }

      // a trace of a user invited again: kept until its first login
      if (isTrace && user.status === UsersRest.Constants.Status.Pending) {
        continue;
      }

      const isSame = comparedFields.every((field) => professor?.user?.[field] === user[field]);
      if (!isSame) {
        changedUsers.push(user);
      }
    }

    // 3. create or update their professors
    let failure = null; // the first failure (the next step is still done)
    if (changedUsers.length) {
      const rChanged = await Private.onUsersAddedOrModified(changedUsers, _ctx);
      failure = rChanged.error ? rChanged : null;
    }

    // 4. keep their professors as traces, or delete them
    if (removedUsers.length) {
      const rRemoved = await ProfessorsService.removeProfessors(removedUsers, _ctx);
      failure ??= rRemoved.error ? rRemoved : null;
    }

    return failure || { status: 200, value: changedUsers.length + removedUsers.length };
  },

  /**
   * create the missing professors, for a resync of all the users: the users that have the professor role in the school
   * and no professor, because the notification that they got the role was lost
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the created professors } or { status, error }
   */
  createMissingProfessors: async (job, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const query = `schools.id=${_ctx.tenantID}&schools.roles=${ProfessorsConstants.Type}&projection=id`;
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const options = { chunkSize: ProfessorsConstants.ResyncUsersChunkSize, ...readOptions };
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

      // 2. the ones without a professor
      const usersIDs = rUsers.value.map((user) => user.id);
      const rProfessors = await DbOpsUtils.getAllByIDs(config, usersIDs, { _id: 0, id: 1 }, _ctx, readOptions);
      if (rProfessors.error) {
        return rProfessors;
      }

      const professorsIDs = new Set(rProfessors.value.map((professor) => professor.id));
      const missingIDs = usersIDs.filter((id) => !professorsIDs.has(id));

      // 3. create their professors, when they have the role in this school
      const rCreated = await Private.updateProfessorsOfUsers(missingIDs, _ctx);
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

  /**
   * users resync: update the professors of some users
   * job: the job of the work (JobsUtils.startJob)
   * usersIDs: the ids of the users; one that the users service does not have was deleted
   * returns { status, value: count of the changed professors } or { status, error }
   */
  onUsersResync: async (job, usersIDs, _ctx) => {
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(usersIDs, ProfessorsConstants.ResyncUsersChunkSize);
    for (const ids of chunks) {
      // 1. update their professors
      const rProfessors = await Private.updateProfessorsOfUsers(ids, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;

      // 2. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the users of all the professors (the regular resync), going through all the professors, then through all the
   * users that have the professor role
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changed professors } or { status, error }
   */
  resyncAllUsers: async (job, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const filter = { filter: {}, projection: { _id: 0, id: 1 } };
    const options = {
      chunkSize: ProfessorsConstants.ResyncUsersChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next professors
      const rProfessors = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, options);
      if (rProfessors.error) {
        return rProfessors;
      }

      if (!rProfessors.value.length) {
        break; // these were all
      }

      // 2. update the ones that are different from their user
      const usersIDs = rProfessors.value.map((professor) => professor.id);
      const rUsers = await Public.onUsersResync(job, usersIDs, _ctx);
      if (rUsers.error) {
        return rUsers;
      }
      changedCount += rUsers.value;
    }

    // 3. some users still have no professor
    const rCreated = await Private.createMissingProfessors(job, _ctx);
    if (rCreated.error) {
      return rCreated;
    }

    return { status: 200, value: changedCount + rCreated.value };
  },
};

module.exports = { ...Public };
