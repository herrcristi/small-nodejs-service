/**
 * Groups references service: what the groups do when the objects of the other services change
 * a group keeps its students and its schedules
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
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
   * returns { status: 202, value: { id } } the job, or { status, error }
   * a placeholder: no group is updated yet, the job ends with 0 changed objects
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
    const jobInfo = v.value.job;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. there is no work yet: finish the job
    console.log(`\n${GroupsConstants.ServiceName}: the resync is not implemented yet, no group is updated`);
    await JobsUtils.finishJob(rJob.value, { status: 200, value: 0 });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
