/**
 * Resync all service: updates all the references of a school, so also the ones whose failed notification was not saved
 *
 * no ids are sent: each target service goes through its own objects, and finds the references that are different
 * example: the students
 * 1. the resync service calls the students service (ResyncTargetsService.resync)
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
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lock)
   * job: { id, innerJobs } the job of the resync, with an inner job for each target service (ResyncJobsService.post)
   * returns { lastResyncTimestamp?, failedTargets } for ResyncSchoolsService.unlock
   *   lastResyncTimestamp: when this resync started; without it the resync is not done yet: some services failed, and
   *     they are called again the next minute
   *   failedTargets: the names of these services, null: none
   */
  resyncAll: async (lockedSchool, job, _ctx) => {
    const startedAt = new Date().toISOString();
    const doneTargets = [];
    const failedTargets = [];

    // 1. the target services, one after the other; when one fails the next ones are still done
    for (const innerJob of job.innerJobs) {
      const { targetServiceName } = innerJob;
      const r = await ResyncTargetsService.resync(lockedSchool, innerJob, {}, _ctx);

      // an admin cancelled the job, or another process has the school now: nothing more is done, and the next resync is
      // at its regular time
      if (r.status === 410) {
        return { lastResyncTimestamp: startedAt, failedTargets: null };
      }

      if (r.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: the resync of the ${targetServiceName} failed: ${r.status} ${r.error.message}`
        );
        failedTargets.push(targetServiceName);
        continue;
      }

      doneTargets.push(targetServiceName);
    }

    // 2. all the references of these services are updated: the notifications saved before are not needed anymore
    // (after a failure they stay, and they are only sent once more)
    await ResyncNotificationsService.deleteAll(doneTargets, startedAt, _ctx);

    // 3. the services that failed are called again the next minute
    if (failedTargets.length) {
      return { failedTargets };
    }

    return { lastResyncTimestamp: startedAt, failedTargets: null };
  },
};

module.exports = { ...Public };
