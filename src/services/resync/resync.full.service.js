/**
 * Resync full service: updates all the references of a school, so also the ones whose failed notification was not saved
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
   * returns { isSent, resyncDelay } the next times of the school (ResyncSchoolsService.unlock)
   */
  resyncAll: async (lockedSchool, job, _ctx) => {
    const { ResyncDelay, ResyncRetryDelay } = ResyncConstants;
    let isFailed = false;

    // 1. the target services, one after the other; when one fails the next ones are still done
    for (const innerJob of job.innerJobs) {
      const r = await ResyncTargetsService.resync(lockedSchool, innerJob, {}, _ctx);
      if (r.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: the resync of the ${innerJob.targetServiceName} failed: ${r.status} ${r.error.message}`
        );
        isFailed = true;
      }

      // an admin cancelled the job, or another process has the school now: nothing more is done
      if (r.status === 410) {
        return { isSent: false, resyncDelay: ResyncDelay };
      }
    }

    // 2. the notifications that are saved, also the ones saved meanwhile
    const rSent = await ResyncNotificationsService.sendAll(lockedSchool, _ctx);
    return { isSent: !rSent.error, resyncDelay: isFailed ? ResyncRetryDelay : ResyncDelay };
  },
};

module.exports = { ...Public };
