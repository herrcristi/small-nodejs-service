/**
 * Resync jobs service: the jobs of the calls to the target services (see ResyncTargetsService)
 *
 * a target service answers a call before its work, and updates an inner job until the work ends; the resync service
 * creates the job, and reads it until its end
 * - the resync of all the references of a school has one job, with an inner job for each target service; the admins see
 *   it on the Jobs page
 * - the failed notifications have a job for each call, that the admins do not see (isInternal); a resync that is done
 *   again for the services that failed too
 *   these can be tried every minute: for JobReuseTime a new try uses the same id, so its job replaces the one of the
 *   last try (getInternalJobID)
 *
 * innerJob: { id, jobID, targetServiceName, _ctx }
 *   id: the inner job that the target service updates, jobID: the job it is in
 *   _ctx: the context of the job, it is in the school of who asked for it (a portal admin: the Portal School)
 */
const CommonUtils = require('../../core/utils/common.utils.js');

const JobsRest = require('../rest/jobs.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncSchoolsService = require('./resync.schools.service.js');

const { State } = JobsRest.Constants;

const Private = {
  /**
   * get error response
   */
  error: (status, msg) => {
    console.log(`\n${ResyncConstants.ServiceName}: ${msg}`);
    return { status, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * the id of an internal job: the same one for JobReuseTime (3 hours), then another one
   * name: 'all', or the name of a target service
   * example: 'students' from 09:00 to 11:59 -> 'resync-students-2026-12-30T09:00:00.000Z'
   *   at 12:00 -> 'resync-students-2026-12-30T12:00:00.000Z'
   */
  getInternalJobID: (name) => {
    const { ServiceName, JobReuseTime } = ResyncConstants;
    const startTime = Math.floor(Date.now() / JobReuseTime) * JobReuseTime;
    return `${ServiceName}-${name}-${new Date(startTime).toISOString()}`;
  },

  /**
   * post a job with an inner job for each target service
   * jobInfo: { titleID, params?, isInternal?, id? }, targetsNames: ['users', 'students', ...]
   * returns { status, value: { id, innerJobs: [innerJob] } } or { status, error }; it never throws
   */
  postJob: async (jobInfo, targetsNames, _ctx) => {
    const innerJobs = targetsNames.map((name) => ({ titleID: `jobs.resync.${name}` }));
    const job = { jobType: ResyncConstants.Type, ...jobInfo, innerJobs };
    let r = null;
    try {
      r = await JobsRest.post(job, _ctx);
    } catch (e) {
      // the jobs service is in the same process and it has thrown: a failure like the others
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not created: ${r.status} ${r.error.message}`);
      return r;
    }

    // the inner jobs are answered in the same order
    const { id: jobID } = r.value;
    const createdJobs = r.value.innerJobs.map(({ id }, index) => {
      return { id, jobID, targetServiceName: targetsNames[index], _ctx };
    });

    return { status: 201, value: { id: jobID, innerJobs: createdJobs } };
  },
};

const Public = {
  /**
   * post the job of the resync of all the references of a school
   * school: { id, name }, targetsNames: the services that are called, in their order
   * _ctx: the context of who asked for the resync
   * options: { isRetry? } true: only the services that failed are called again, and the admins do not see it
   * returns { status, value: { id, innerJobs: [innerJob] } } or { status, error }
   * example: targetsNames: ['users', 'students']
   *   value: { id: 'J1', innerJobs: [{ id: 'J2', targetServiceName: 'users', ... }, { id: 'J3', ... }] }
   */
  post: async (school, targetsNames, _ctx, options = null) => {
    const jobInfo = { titleID: 'jobs.resync', params: { school: school.name } };
    if (options?.isRetry) {
      Object.assign(jobInfo, { isInternal: true, id: Private.getInternalJobID('all') });
    }

    return await Private.postJob(jobInfo, targetsNames, _ctx);
  },

  /**
   * post the job of a call for some failed notifications; the admins do not see it
   * a school has one for each target service (getInternalJobID)
   * returns { status, value: innerJob } or { status, error }
   */
  postInternal: async (targetServiceName, _ctx) => {
    const id = Private.getInternalJobID(targetServiceName);
    const jobInfo = { titleID: 'jobs.resync.notifications', isInternal: true, id };
    const r = await Private.postJob(jobInfo, [targetServiceName], _ctx);
    return r.error ? r : { status: 201, value: r.value.innerJobs[0] };
  },

  /**
   * get the inner job as it is now
   * returns { status, value: { state, params, modifiedCount } } or { status, error }; it never throws
   *   modifiedCount: the one of the job, increased by each update of the target service, also when nothing is different
   */
  get: async (innerJob) => {
    let r = null;
    try {
      const projection = { id: 1, modifiedCount: 1, innerJobs: 1 };
      r = await JobsRest.getOne(innerJob.jobID, projection, innerJob._ctx);
    } catch (e) {
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not read: ${r.status} ${r.error.message}`);
      return r;
    }

    const { modifiedCount, innerJobs } = r.value;
    const job = innerJobs.find(({ id }) => id === innerJob.id);
    if (!job) {
      // the job of another try, with the same id: an older one (a late answer of the database), or a newer one (another
      // process has the school now, waitForEnd finds it out)
      return Private.error(409, `The job ${innerJob.jobID} is of another try`);
    }

    const { state, params } = job;
    return { status: 200, value: { state, params, modifiedCount } };
  },

  /**
   * end the inner job of a work that is not waited anymore: a work that still runs stops at its next update of the job
   * state: 'failed' or 'cancelled'
   * it never throws; a failure is only logged: the jobs service cancels by itself a job that nobody updates
   */
  end: async (innerJob, state) => {
    let r = null;
    try {
      const jobInfo = { state, messageID: ResyncConstants.JobMessages.failed, params: {} };
      r = await JobsRest.put(innerJob.id, jobInfo, innerJob._ctx);
    } catch (e) {
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not ended: ${r.status} ${r.error.message}`);
    }
  },

  /**
   * wait until the target service ends its work
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lock)
   * returns { status, value: count of the changed objects } or { status, error }
   *   410: the resync must stop: its job was cancelled, or another process has the school now
   *   500: the work failed, 504: the target service does not update the job anymore, 404: the job was deleted
   */
  waitForEnd: async (lockedSchool, innerJob, _ctx) => {
    const { PollInterval, MaxPollInterval, InactivityTimeout } = ResyncConstants;
    const { targetServiceName } = innerJob;
    let lastModifiedCount = null; // the modifiedCount of the job, when it was different the last time
    let lastModifiedAt = Date.now(); // and when that was, by the clock of this process

    for (let readCount = 1; ; readCount++) {
      // 1. wait 1 s, then 2 s, 3 s, 4 s, and 5 s from then on
      await CommonUtils.sleep(Math.min(readCount * PollInterval, MaxPollInterval));

      // 2. keep the school locked; another process has it now: it does the rest of the work
      const rLock = await ResyncSchoolsService.extendLock(lockedSchool, _ctx);
      if (rLock.error) {
        await Public.end(innerJob, State.Cancelled);
        return { status: 410, error: rLock.error };
      }

      // 3. read the job; when it can not be read, it is read again the next time
      const rJob = await Public.get(innerJob);
      if (rJob.status === 404) {
        // it does not exist anymore (its school was deleted, with its jobs)
        return rJob;
      }

      const { state, params, modifiedCount } = rJob.value || {};

      // 4. the work has ended
      if (state === State.Success) {
        return { status: 200, value: params?.count || 0 };
      }
      if (state === State.Cancelled) {
        return Private.error(410, `The resync of the ${targetServiceName} was cancelled`);
      }
      if (state === State.Failed) {
        return Private.error(500, `The resync of the ${targetServiceName} failed`);
      }

      // 5. the work goes on
      if (!rJob.error && modifiedCount !== lastModifiedCount) {
        lastModifiedCount = modifiedCount;
        lastModifiedAt = Date.now();
      }

      // 6. the job did not change for too long: the target service was stopped, or it hangs
      if (Date.now() - lastModifiedAt > InactivityTimeout) {
        await Public.end(innerJob, State.Failed);
        return Private.error(504, `The ${targetServiceName} service does not update its job anymore`);
      }
    }
  },
};

module.exports = { ...Public };
