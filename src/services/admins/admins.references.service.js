/**
 * Admins references service: what the admins do when the objects of the other services change
 * an admin keeps its user
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references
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

const Private = {
  /**
   * resync all the references of all the admins (the regular resync): only their users
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAll: async (job, _ctx) => {
    return await AdminsReferencesUsersService.resyncAllUsers(job, _ctx);
  },

  /**
   * update the admins that reference some changed objects of another service
   * job: the job of the work (JobsUtils.startJob)
   * referencesInfo: { referenceServiceName, referenceIDs } the service that has the changed objects, and their ids;
   *   {}: all the references of the admins (the regular resync)
   * returns { status, value: count of the changes } or { status, error }
   */
  onResync: async (job, referencesInfo, _ctx) => {
    const { referenceServiceName, referenceIDs } = referencesInfo;
    switch (referenceServiceName) {
      case undefined:
        return await Private.resyncAll(job, _ctx);

      case UsersRest.Constants.ServiceName:
        return await AdminsReferencesUsersService.onUsersResync(job, referenceIDs, _ctx);

      default:
        console.log(
          `\n${AdminsConstants.ServiceName}: the resync of ${referenceServiceName} is ignored (no reference to it)`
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
      console.log(`\n${AdminsConstants.ServiceName}: the resync has thrown: ${CommonUtils.getLogError(e)}`);
      r = { status: 500, error: { message: e.message, error: e } };
    }

    await JobsUtils.finishJob(job, r);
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
   * returns { status: 202, value: { id } } the job, before the work, or { status, error }: nothing is done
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
