/**
 * Admins references service: what the admins do when the objects of the other services change
 * an admin keeps its user
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
 * the references, with the fields that are kept, are in AdminsService.getReferences
 * what the admins do for each of these services is in its own file: admins.references.<service>.service.js
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const AdminsConstants = require('./admins.constants.js');
const AdminsService = require('./admins.service.js');
const AdminsReferencesUsersService = require('./admins.references.users.service.js');
const AdminsReferencesSchoolsService = require('./admins.references.schools.service.js');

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
        return await AdminsReferencesSchoolsService.onSchoolsNotification(notification, _ctx);

      case UsersRest.Constants.ServiceName:
        return await AdminsReferencesUsersService.onUsersNotification(notification, _ctx);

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
      return AdminsService.errorNoTenant(_ctx);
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
