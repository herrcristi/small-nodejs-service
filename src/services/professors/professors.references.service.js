/**
 * Professors references service: what the professors do when the objects of the other services change
 * a professor keeps its user, its classes and its schedules
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
 * the references, with the fields that are kept, are in ProfessorsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsService = require('./professors.service.js');
const ProfessorsDatabase = require('./professors.database.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is a professor again (the role was given again)
  },

  Notification: NotificationsUtils.Constants.Notification,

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
   * classes notification: the classes referenced by the professors
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the class is removed from the professors
   * (a class is given to a professor by the edit of the professor, not by a notification)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await ProfessorsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classesRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted classes
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${ProfessorsConstants.ServiceName}: remove the deleted class ${schoolClass.id} from the professors`
      );
      const rRemove = await DbOpsUtils.deleteManyReferences(config, classesRef, { id: schoolClass.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to remove the class ${schoolClass.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schedules notification: a schedule is in the schedules of its professors (the professors it lists)
   * - added, modified: the schedule is added to its professors (the ones that do not have it yet), removed from the
   *   professors that are not in it anymore (a professor removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the professors
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await ProfessorsService.getConfig(_ctx);
    const [, , schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the professors of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.professors)) {
        const scheduleProfessorsIDs = schedule.professors.map((professor) => professor.id);

        // added to its professors
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleProfessorsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the professors that are not in it anymore
        const otherProfessors = { filter: { id: { $nin: scheduleProfessorsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherProfessors
        );
        if (rRemove.error) {
          console.log(
            `\n${ProfessorsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${ProfessorsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the professors`
      );
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its professors: the
   * collection of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection professors_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${ProfessorsConstants.ServiceName}: drop the professors of the deleted school ${school.id}`);
      const r = await ProfessorsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to drop the professors of ${school.id}: ${r.error.message}`
        );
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
   * notification: the objects referenced by the professors follow their sources (each source has its own flow)
   * - users: the professors of the users with the professor role (created, status, referenced user), kept as traces or
   *   deleted when the role is removed
   * - classes: the referenced classes of the professors
   * - schedules: a schedule is in the schedules of its professors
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
      case ClassesRest.Constants.ServiceName:
        return await Private.onClassesNotification(notification, _ctx);
      case SchedulesRest.Constants.ServiceName:
        return await Private.onSchedulesNotification(notification, _ctx);
      default:
        console.log(
          `\n${ProfessorsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * resync (is internal): the resync service calls it, to update the professors as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the professors that reference these objects (their notification was
   *     lost); without them: all the professors (the regular resync)
   * returns { status: 202, value: { id } } the job, or { status, error }
   * a placeholder: no professor is updated yet, the job ends with 0 changed objects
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
    console.log(`\n${ProfessorsConstants.ServiceName}: the resync is not implemented yet, no professor is updated`);
    await JobsUtils.finishJob(rJob.value, { status: 200, value: 0 });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
