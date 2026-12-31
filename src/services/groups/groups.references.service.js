/**
 * Groups references service: what the groups do when the objects of the other services change
 * a group keeps its students and its schedules
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references
 * the references, with the fields that are kept, are in GroupsService.getReferences
 * what the groups do for each of these services is in its own file: groups.references.<service>.service.js
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const GroupsConstants = require('./groups.constants.js');
const GroupsService = require('./groups.service.js');
const GroupsReferencesStudentsService = require('./groups.references.students.service.js');
const GroupsReferencesSchedulesService = require('./groups.references.schedules.service.js');
const GroupsReferencesSchoolsService = require('./groups.references.schools.service.js');

const Private = {
  /**
   * resync all the references of all the groups (the regular resync)
   * each reference comes from another service: when one of them fails (it is stopped), the others are still updated,
   * and the first failure is returned at the end
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAll: async (job, _ctx) => {
    const rStudents = await GroupsReferencesStudentsService.resyncAllStudents(job, _ctx);
    if (rStudents.status === JobsUtils.Constants.EndedStatus) {
      return rStudents; // the job was cancelled
    }

    const rSchedules = await GroupsReferencesSchedulesService.resyncAllSchedules(job, _ctx);

    const failure = [rStudents, rSchedules].find((r) => r.error);
    if (failure) {
      return failure;
    }

    return { status: 200, value: rStudents.value + rSchedules.value };
  },

  /**
   * update the groups that reference some changed objects of another service
   * job: the job of the work (JobsUtils.startJob)
   * referencesInfo: { referenceServiceName, referenceIDs, previousIDs? } the service that has the changed objects,
   *   their ids, and the previous ids of the ones that got another id
   *   {}: all the references of the groups (the regular resync)
   * returns { status, value: count of the changes } or { status, error }
   */
  onResync: async (job, referencesInfo, _ctx) => {
    const { referenceServiceName, referenceIDs = [], previousIDs = [] } = referencesInfo;
    // the students: the groups can still have the previous id
    // example: [{ id: 'jane', previousID: 'old1' }] -> ['jane', 'old1']
    const allIDs = [...referenceIDs, ...previousIDs.map(({ previousID }) => previousID)];
    switch (referenceServiceName) {
      case undefined:
        return await Private.resyncAll(job, _ctx);

      case StudentsRest.Constants.ServiceName:
        return await GroupsReferencesStudentsService.onStudentsResync(job, allIDs, _ctx);

      case SchedulesRest.Constants.ServiceName:
        return await GroupsReferencesSchedulesService.onSchedulesResync(job, referenceIDs, _ctx);

      default:
        console.log(
          `\n${GroupsConstants.ServiceName}: the resync of ${referenceServiceName} is ignored (no reference to it)`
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
      console.log(`\n${GroupsConstants.ServiceName}: the resync has thrown: ${CommonUtils.getLogError(e)}`);
      r = { status: 500, error: { message: e.message, error: e } };
    }

    await JobsUtils.finishJob(job, r);
  },
};

const Public = {
  /**
   * notification: the objects referenced by the groups follow their sources (each source has its own flow)
   * - students: the students referenced by the groups (the groups whose referenced students changed are notified)
   * - schedules: a schedule is in the schedules of its groups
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
        return await GroupsReferencesSchoolsService.onSchoolsNotification(notification, _ctx);

      case StudentsRest.Constants.ServiceName:
        return await GroupsReferencesStudentsService.onStudentsNotification(notification, _ctx);

      case SchedulesRest.Constants.ServiceName:
        return await GroupsReferencesSchedulesService.onSchedulesNotification(notification, _ctx);

      default:
        console.log(
          `\n${GroupsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * resync (is internal): the resync service calls it, to update the groups as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the groups that reference these objects (their notification was lost);
   *     previousIDs: the ones of them that got another id
   *     without them: all the groups (the regular resync)
   * returns { status: 202, value: { id } } the job, before the work, or { status, error }: nothing is done
   */
  resync: async (resyncInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return GroupsService.errorNoTenant(_ctx);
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
