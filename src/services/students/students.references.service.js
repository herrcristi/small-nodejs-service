/**
 * Students references service: what the students do when the objects of the other services change
 * a student keeps its user, its classes, its groups and its schedules
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references
 * the references, with the fields that are kept, are in StudentsService.getReferences
 * what the students do for each of these services is in its own file: students.references.<service>.service.js
 */
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');
const StudentsReferencesUsersService = require('./students.references.users.service.js');
const StudentsReferencesClassesService = require('./students.references.classes.service.js');
const StudentsReferencesGroupsService = require('./students.references.groups.service.js');
const StudentsReferencesSchedulesService = require('./students.references.schedules.service.js');
const StudentsReferencesSchoolsService = require('./students.references.schools.service.js');

const Private = {
  /**
   * resync all the references of all the students (the regular resync)
   * each reference comes from another service: when one of them fails (it is stopped), the others are still updated,
   * and the first failure is returned at the end
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAll: async (job, _ctx) => {
    const rUsers = await StudentsReferencesUsersService.resyncAllUsers(job, _ctx);
    if (rUsers.status === JobsUtils.Constants.EndedStatus) {
      return rUsers; // the job was cancelled
    }

    const rClasses = await StudentsReferencesClassesService.resyncAllClasses(job, _ctx);
    if (rClasses.status === JobsUtils.Constants.EndedStatus) {
      return rClasses; // the job was cancelled
    }

    const rGroups = await StudentsReferencesGroupsService.resyncAllGroups(job, _ctx);
    if (rGroups.status === JobsUtils.Constants.EndedStatus) {
      return rGroups; // the job was cancelled
    }

    const rSchedules = await StudentsReferencesSchedulesService.resyncAllSchedules(job, _ctx);

    const failure = [rUsers, rClasses, rGroups, rSchedules].find((r) => r.error);
    if (failure) {
      return failure;
    }

    return { status: 200, value: rUsers.value + rClasses.value + rGroups.value + rSchedules.value };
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
        return await Private.resyncAll(job, _ctx);

      case UsersRest.Constants.ServiceName:
        return await StudentsReferencesUsersService.onUsersResync(job, referenceIDs, _ctx);

      case ClassesRest.Constants.ServiceName:
        return await StudentsReferencesClassesService.onClassesResync(job, referenceIDs, _ctx);

      case GroupsRest.Constants.ServiceName:
        return await StudentsReferencesGroupsService.onGroupsResync(job, referenceIDs, _ctx);

      case SchedulesRest.Constants.ServiceName:
        return await StudentsReferencesSchedulesService.onSchedulesResync(job, referenceIDs, _ctx);

      default:
        console.log(
          `\n${StudentsConstants.ServiceName}: the resync of ${referenceServiceName} is ignored (no reference to it)`
        );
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
        return await StudentsReferencesSchoolsService.onSchoolsNotification(notification, _ctx);

      case UsersRest.Constants.ServiceName:
        return await StudentsReferencesUsersService.onUsersNotification(notification, _ctx);

      case ClassesRest.Constants.ServiceName:
        return await StudentsReferencesClassesService.onClassesNotification(notification, _ctx);

      case GroupsRest.Constants.ServiceName:
        return await StudentsReferencesGroupsService.onGroupsNotification(notification, _ctx);

      case SchedulesRest.Constants.ServiceName:
        return await StudentsReferencesSchedulesService.onSchedulesNotification(notification, _ctx);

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
   */
  resync: async (resyncInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return StudentsService.errorNoTenant(_ctx);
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
