/**
 * Resync all service: updates all the references of a school, so also the ones whose failed notification was not saved
 *
 * no ids are sent: each target service goes through its own objects, and finds the references that are different
 * example: the students
 * 1. the resync service calls the students service (ResyncTargetsService.resyncTargetService)
 * 2. the students service reads its own students, some at a time, and compares their references with the objects they
 *    point to (their users, their classes, ...), that it reads from the other services
 * 3. the students service updates the students that are different
 * 4. the resync service sees the end of the work in its job, and calls the next service
 */
const ResyncConstants = require('./resync.constants.js');
const ResyncNotificationsService = require('./resync.notifications.service.js');
const ResyncTargetsService = require('./resync.targets.service.js');

const Public = {
  /**
   * update all the references of a school (the tenant of _ctx)
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lockSchool)
   * job: { id, innerJobs } the job of the resync, with an inner job for each target service (ResyncJobsService.post)
   * returns { startedAt, isCancelled, failedTargetServicesNames }
   *   startedAt: when it started
   *   isCancelled: an admin cancelled the job, or another process has the school now: it stopped there
   *   failedTargetServicesNames: the services that failed, [] when all of them are done
   */
  resyncAll: async (lockedSchool, job, _ctx) => {
    const startedAt = new Date().toISOString();
    const doneTargetServicesNames = [];
    const failedTargetServicesNames = [];

    // 1. the target services, one after the other; when one fails the next ones are still done
    for (const innerJob of job.innerJobs) {
      const { targetServiceName } = innerJob;
      const r = await ResyncTargetsService.resyncTargetService(lockedSchool, innerJob, {}, _ctx);
      if (r.status === 410) {
        return { startedAt, isCancelled: true, failedTargetServicesNames };
      }

      if (r.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: the resync of the ${targetServiceName} failed: ${r.status} ${r.error.message}`
        );
        failedTargetServicesNames.push(targetServiceName);
        continue;
      }

      doneTargetServicesNames.push(targetServiceName);
    }

    // 2. all the references of these services are updated: the notifications saved before are not needed anymore
    // (after a failure they stay, and they are only sent once more)
    await ResyncNotificationsService.deleteAll(doneTargetServicesNames, startedAt, _ctx);

    return { startedAt, isCancelled: false, failedTargetServicesNames };
  },
};

module.exports = { ...Public };
