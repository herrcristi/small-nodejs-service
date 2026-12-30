/**
 * Students references service: what the students do when the objects of the other services change
 * a student keeps its user, its classes, its groups and its schedules
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (only the groups for now)
 * the references, with the fields that are kept, are in StudentsService.getReferences
 */
const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const EventsRest = require('../rest/events.rest.js');
const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');
const StudentsDatabase = require('./students.database.js');

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    Restore: 'restore', // a trace is a student again (the role was given again)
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

  /**
   * classes notification: the classes referenced by the students
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the class is removed from the students
   * (a class is given to a student by the edit of the student, not by a notification)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classesRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted classes
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted class ${schoolClass.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, classesRef, { id: schoolClass.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the class ${schoolClass.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * groups notification: a group is in the groups of its students (the students it lists)
   * - added, modified: the group is added to its students (the ones that do not have it yet), removed from the
   *   students that are not in it anymore (a student removed from it keeps its other groups), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the group was deleted): the group is removed from all the students
   * a failure is logged and the next groups are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onGroupsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]

    const addedGroups = notification[Private.Notification.Added] || [];
    const modifiedGroups = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next groups are still done)
    for (const group of [...addedGroups, ...modifiedGroups]) {
      const referencedGroup = CommonUtils.getProjectedObj(group, groupsRef.projection);

      // the students of the group (a notification without them changes only where it is referenced)
      if (Array.isArray(group.students)) {
        const groupStudentsIDs = group.students.map((student) => student.id);

        // added to its students
        const rAdd = await DbOpsUtils.addManyReferences(config, groupStudentsIDs, groupsRef, referencedGroup, _ctx);
        if (rAdd.error) {
          console.log(`\n${StudentsConstants.ServiceName}: failed to add the group ${group.id}: ${rAdd.error.message}`);
          failure ??= rAdd;
          continue;
        }

        // removed from the students that are not in it anymore
        const otherStudents = { filter: { id: { $nin: groupStudentsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id: group.id }, _ctx, otherStudents);
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the group ${group.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, groupsRef, referencedGroup, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced group ${group.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted groups
    for (const group of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted group ${group.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id: group.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the group ${group.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schedules notification: a schedule is in the schedules of its students (the students it lists)
   * - added, modified: the schedule is added to its students (the ones that do not have it yet), removed from the
   *   students that are not in it anymore (a student removed from it keeps its other schedules), and where it is
   *   referenced it is updated (only the older ones, modifiedCount)
   * - removed (the schedule was deleted): the schedule is removed from all the students
   * a failure is logged and the next schedules are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchedulesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, , , schedulesRef] = config.references; // schedules[]

    const addedSchedules = notification[Private.Notification.Added] || [];
    const modifiedSchedules = notification[Private.Notification.Modified] || [];
    let failure = null; // the first failure (the next schedules are still done)
    for (const schedule of [...addedSchedules, ...modifiedSchedules]) {
      const referencedSchedule = CommonUtils.getProjectedObj(schedule, schedulesRef.projection);

      // the students of the schedule (a notification without them changes only where it is referenced)
      if (Array.isArray(schedule.students)) {
        const scheduleStudentsIDs = schedule.students.map((student) => student.id);

        // added to its students
        const rAdd = await DbOpsUtils.addManyReferences(
          config,
          scheduleStudentsIDs,
          schedulesRef,
          referencedSchedule,
          _ctx
        );
        if (rAdd.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to add the schedule ${schedule.id}: ${rAdd.error.message}`
          );
          failure ??= rAdd;
          continue;
        }

        // removed from the students that are not in it anymore
        const otherStudents = { filter: { id: { $nin: scheduleStudentsIDs } } };
        const rRemove = await DbOpsUtils.deleteManyReferences(
          config,
          schedulesRef,
          { id: schedule.id },
          _ctx,
          otherStudents
        );
        if (rRemove.error) {
          console.log(
            `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
          );
          failure ??= rRemove;
          continue;
        }
      }

      // where it is referenced
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schedulesRef, referencedSchedule, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced schedule ${schedule.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schedules
    for (const schedule of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted schedule ${schedule.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schedulesRef, { id: schedule.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the schedule ${schedule.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its students: the
   * collection of the school is dropped, its traces too; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> the collection students_school1 is dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: drop the students of the deleted school ${school.id}`);
      const r = await StudentsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to drop the students of ${school.id}: ${r.error.message}`
        );
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },

  /**
   * update the students of some groups, for a resync: a student gets the groups that it joined, loses the ones that it
   * left, and its older ones are updated
   * groups: [{ id, modifiedCount, ..., students: [{ id }] }] the groups with the ids of all their students
   * readTimestamp: the time just before the groups were read
   * returns { status, value: count of the changes } or { status, error }
   */
  updateStudentsOfGroups: async (groups, readTimestamp, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]

    const referencedGroups = groups.map((group) => ({
      objInfo: CommonUtils.getProjectedObj(group, groupsRef.projection),
      targetsIDs: (group.students || []).map((student) => student.id),
    }));

    // a student that was changed after the groups were read keeps its groups: a notification may have just set them
    // example: the group A was read with john, then john left it: its notification deleted A from john, and A must not
    // be added back
    const filter = { lastModifiedTimestamp: { $not: { $gte: readTimestamp } } };
    return await DbOpsUtils.putManyReferences(config, groupsRef, referencedGroups, _ctx, { filter });
  },

  /**
   * groups resync: update the students of some groups
   * job: the job of the work (JobsUtils.startJob)
   * groupsIDs: the ids of the groups; one that the groups service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onGroupsResync: async (job, groupsIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, , groupsRef] = config.references; // groups[]
    const projection = { ...groupsRef.projection, 'students.id': 1, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(groupsIDs, StudentsConstants.ResyncGroupsChunkSize);
    for (const ids of chunks) {
      // 1. the groups with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rGroups = await GroupsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rGroups.error) {
        return rGroups;
      }

      // 2. update their students
      const rStudents = await Private.updateStudentsOfGroups(rGroups.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;

      // 3. the groups that were not found were deleted: they are deleted from the students too
      const foundIDs = new Set(rGroups.value.map((group) => group.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      for (const id of deletedIDs) {
        const rDeleted = await DbOpsUtils.deleteManyReferences(config, groupsRef, { id }, _ctx);
        if (rDeleted.error) {
          return rDeleted;
        }
        changedCount += rDeleted.value;
      }

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * the groups that were deleted are deleted from the students that still have them, for a resync of all the groups
   * job: the job of the work (JobsUtils.startJob)
   * groupsIDs: the ids of all the groups
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedGroups: async (job, groupsIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const haveOtherGroups = { groups: { $elemMatch: { id: { $nin: groupsIDs } } } };
    const filter = { filter: haveOtherGroups, projection: { _id: 0, id: 1, 'groups.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(groupsIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next students that have other groups than these ones
      const rStudents = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rStudents.error) {
        return rStudents;
      }

      if (!rStudents.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other groups: they were deleted, or they were created meanwhile (they are read by their ids)
      const studentsGroupsIDs = ReferencesUtils.getReferencesIDs(rStudents.value, 'groups[]');
      const otherIDs = studentsGroupsIDs.filter((id) => !knownIDs.has(id));
      const rGroups = await Private.onGroupsResync(job, otherIDs, _ctx);
      if (rGroups.error) {
        return rGroups;
      }
      changedCount += rGroups.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many students can have the same one: it is done once
    }
  },

  /**
   * resync the groups of all the students (the regular resync), going through all the groups
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllGroups: async (job, _ctx) => {
    const [, , groupsRef] = StudentsService.getReferences(); // groups[]
    const fields = [...Object.keys(groupsRef.projection), 'students.id'];
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: StudentsConstants.ResyncGroupsChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const groupsIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next 100 groups with the ids of their students, as they are now
      const readTimestamp = new Date().toISOString();
      const rGroups = await GroupsRest.enumAll(query, iterator, _ctx, options);
      if (rGroups.error) {
        return rGroups;
      }

      if (!rGroups.value.length) {
        break; // these were all
      }

      // 2. update their students
      const rStudents = await Private.updateStudentsOfGroups(rGroups.value, readTimestamp, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;
      rGroups.value.forEach((group) => groupsIDs.push(group.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some students still have groups that were deleted
    const rDeleted = await Private.resyncDeletedGroups(job, groupsIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },

  /**
   * update the students that reference some changed objects of another service
   * job: the job of the work (JobsUtils.startJob)
   * referencesInfo: { referenceServiceName, referenceIDs } the service that has the changed objects, and their ids;
   *   {}: all the references of the students (the regular resync)
   * returns { status, value: count of the changes } or { status, error }
   */
  onResync: async (job, referencesInfo, _ctx) => {
    const { referenceServiceName, referenceIDs } = referencesInfo;
    switch (referenceServiceName) {
      case undefined:
        return await Private.resyncAllGroups(job, _ctx);

      case GroupsRest.Constants.ServiceName:
        return await Private.onGroupsResync(job, referenceIDs, _ctx);

      default:
        console.log(`\n${StudentsConstants.ServiceName}: the resync of ${referenceServiceName} is not implemented yet`);
        return { status: 200, value: 0 };
    }
  },

  /**
   * do the work of a resync, then finish its job; it never throws: nobody waits for it
   * job, referencesInfo: see onResync
   */
  doResync: async (job, referencesInfo, _ctx) => {
    let r = null;
    try {
      r = await Private.onResync(job, referencesInfo, _ctx);
    } catch (e) {
      console.log(`\n${StudentsConstants.ServiceName}: the resync has thrown: ${CommonUtils.getLogError(e)}`);
      r = { status: 500, error: { message: e.message, error: e } };
    }

    await JobsUtils.finishJob(job, r);
  },
};

const Public = {
  /**
   * notification: the objects referenced by the students follow their sources (each source has its own flow)
   * - users: the students of the users with the student role (created, status, referenced user), kept as traces or
   *   deleted when the role is removed
   * - classes: the referenced classes of the students
   * - groups: a group is in the groups of its students
   * - schedules: a schedule is in the schedules of its students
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
      case GroupsRest.Constants.ServiceName:
        return await Private.onGroupsNotification(notification, _ctx);
      case SchedulesRest.Constants.ServiceName:
        return await Private.onSchedulesNotification(notification, _ctx);
      default:
        console.log(
          `\n${StudentsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * resync (is internal): the resync service calls it, to update the students as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the students that reference these objects (their notification was lost);
   *     without them: all the students (the regular resync)
   * returns { status: 202, value: { id } } the job, before the work, or { status, error }: nothing is done
   * only the groups of the students are updated for now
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
    const { job: jobInfo, ...referencesInfo } = v.value;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. do the work, then finish the job
    // the work can be longer than the call of the resync service (30 s), which is answered now
    /* no await */ Private.doResync(rJob.value, referencesInfo, { ..._ctx });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
