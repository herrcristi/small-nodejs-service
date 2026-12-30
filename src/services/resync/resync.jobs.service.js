/**
 * Resync jobs service: the jobs of the calls to the target services (see ResyncTargetsService)
 *
 * a target service answers a call before its work, and updates an inner job until the work ends; the resync service
 * creates the job, and reads it until its end
 * - the resync of all the references of a school has one job, with an inner job for each target service; the admins see
 *   it on the Jobs page
 * - the resync of all the schools has one job too, that the portal admins see (startAllSchoolsJob); the job of each
 *   school is then an internal one
 * - the failed notifications have a job for each call, that the admins do not see (isInternal); a resync that is done
 *   again for the services that failed too
 *
 * innerJob: { id, jobID, targetServiceName, _ctx, allSchoolsJob? }
 *   id: the inner job that the target service updates, jobID: the job it is in
 *   _ctx: the context of the job, it is in the school, or in the Portal School when a portal admin asked for it
 *   allSchoolsJob: the job of the resync of all the schools, when it is a part of it
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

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
   * post a job with an inner job for each target service
   * jobInfo: { titleID, params?, isInternal? }, targetServicesNames: ['users', 'students', ...]
   * returns { status, value: { id, innerJobs: [innerJob] } } or { status, error }; it never throws
   */
  postJob: async (jobInfo, targetServicesNames, _ctx) => {
    const innerJobs = targetServicesNames.map((name) => ({ titleID: `jobs.resync.${name}` }));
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
      return { id, jobID, targetServiceName: targetServicesNames[index], _ctx };
    });

    return { status: 201, value: { id: jobID, innerJobs: createdJobs } };
  },

  /**
   * end an inner job
   * jobInfo: { state, messageID, params }
   * it never throws; a failure is only logged: the jobs service cancels by itself a job that nobody updates
   */
  endJob: async (id, jobInfo, _ctx) => {
    let r = null;
    try {
      r = await JobsRest.put(id, jobInfo, _ctx);
    } catch (e) {
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not ended: ${r.status} ${r.error.message}`);
    }
  },
};

const Public = {
  /**
   * post the job of the resync of all the references of a school
   * school: { id, name }, targetServicesNames: the services that are called, in their order
   * _ctx: the context of who asked for the resync
   * options: { isInternal?, allSchoolsJob? }
   *   isInternal: true: the admins do not see it
   *   allSchoolsJob: the job of the resync of all the schools, when the school is a part of it (startAllSchoolsJob)
   * returns { status, value: { id, innerJobs: [innerJob] } } or { status, error }
   * example: targetServicesNames: ['users', 'students']
   *   value: { id: 'J1', innerJobs: [{ id: 'J2', targetServiceName: 'users', ... }, { id: 'J3', ... }] }
   */
  post: async (school, targetServicesNames, _ctx, options = null) => {
    const jobInfo = { titleID: 'jobs.resync', params: { school: school.name } };
    if (options?.isInternal) {
      jobInfo.isInternal = true;
    }

    const r = await Private.postJob(jobInfo, targetServicesNames, _ctx);
    if (!r.error && options?.allSchoolsJob) {
      r.value.innerJobs.forEach((innerJob) => (innerJob.allSchoolsJob = options.allSchoolsJob));
    }

    return r;
  },

  /**
   * if a resync of all the schools is in progress
   * _ctx: the context of a portal admin, the job is in the Portal School
   * returns { status, value: true or false } or { status, error }
   */
  isAllSchoolsJobInProgress: async (_ctx) => {
    // a job whose process has stopped is not in the list: the jobs service cancels a job without activity
    const states = JobsRest.Constants.NotEndedStates.join(',');
    const queryParams = `jobType=${ResyncConstants.AllSchoolsType}&state=${states}&projection=id&limit=1`;

    const r = await JobsRest.getAll(queryParams, _ctx);
    return r.error ? r : { status: 200, value: r.value.length > 0 };
  },

  /**
   * post and start the job of the resync of all the schools; it has one inner job, for all of them
   * _ctx: the context of the portal admin who asked for it
   * returns { status, value: { id, allSchoolsJob } } or { status, error }
   *   id: the job, allSchoolsJob: its inner job, for JobsUtils.updateJob and finishAllSchoolsJob
   */
  startAllSchoolsJob: async (_ctx) => {
    const jobInfo = { jobType: ResyncConstants.AllSchoolsType, titleID: 'jobs.resync.all' };
    const rJob = await Private.postJob(jobInfo, ['schools'], _ctx);
    if (rJob.error) {
      return rJob;
    }
    const { id, innerJobs } = rJob.value;

    const innerJobInfo = { id: innerJobs[0].id, tenantID: _ctx.tenantID };
    const rStart = await JobsUtils.startJob({ service: JobsRest }, innerJobInfo, _ctx);
    return rStart.error ? rStart : { status: 201, value: { id, allSchoolsJob: rStart.value } };
  },

  /**
   * finish the job of the resync of all the schools; it never throws
   * doneCount: how many schools are done, failedSchoolsNames: the names of the other ones
   * example of the text: 'Schools that could not be resynced: 2 (North, South)'
   */
  finishAllSchoolsJob: async (allSchoolsJob, doneCount, failedSchoolsNames) => {
    const { id, _ctx } = allSchoolsJob;

    if (!failedSchoolsNames.length) {
      const jobInfo = {
        state: State.Success,
        messageID: 'jobs.resync.all.done',
        params: { count: doneCount },
      };

      await Private.endJob(id, jobInfo, _ctx);
      return;
    }

    // only the first names: all of them can be too long for a text
    const names = failedSchoolsNames.slice(0, ResyncConstants.MaxFailedSchoolsNames);
    if (names.length < failedSchoolsNames.length) {
      names.push('...');
    }

    const params = { count: failedSchoolsNames.length, schools: names.join(', ') };
    await Private.endJob(
      id,
      {
        state: State.Failed,
        messageID: 'jobs.resync.all.failed',
        params,
      },
      _ctx
    );
  },

  /**
   * post the job of a call for some failed notifications; the admins do not see it
   * returns { status, value: innerJob } or { status, error }
   */
  postInternal: async (targetServiceName, _ctx) => {
    const jobInfo = { titleID: 'jobs.resync.notifications', isInternal: true };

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
    const { state, params } = innerJobs.find(({ id }) => id === innerJob.id);
    return { status: 200, value: { state, params, modifiedCount } };
  },

  /**
   * end the inner job of a work that is not waited anymore: a work that still runs stops at its next update of the job
   * state: 'failed' or 'cancelled'
   * it never throws
   */
  end: async (innerJob, state) => {
    const jobInfo = { state, messageID: ResyncConstants.JobMessages.failed, params: {} };
    await Private.endJob(innerJob.id, jobInfo, innerJob._ctx);
  },

  /**
   * wait until the target service ends its work
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lockSchool)
   * returns { status, value: count of the changed objects } or { status, error }
   *   410: the resync must stop: its job (or the one of all the schools) was cancelled, or another process has the
   *     school now
   *   500: the work failed, 504: the target service does not update the job anymore, 404: the job was deleted
   */
  waitForEnd: async (lockedSchool, innerJob, _ctx) => {
    const { PollInterval, MaxPollInterval, InactivityTimeout } = ResyncConstants;
    const { targetServiceName, allSchoolsJob } = innerJob;
    let lastModifiedCount = null; // the modifiedCount of the job, when it was different the last time
    let lastModifiedAt = Date.now(); // and when that was, by the clock of this process

    for (let readCount = 1; ; readCount++) {
      // 1. wait 1 s, then 2 s, 3 s, 4 s, and 5 s from then on
      await CommonUtils.sleep(Math.min(readCount * PollInterval, MaxPollInterval));

      // 2. keep the school locked; another process has it now: it does the rest of the work
      const rLock = await ResyncSchoolsService.extendSchoolLock(lockedSchool, _ctx);
      if (rLock.error) {
        await Public.end(innerJob, State.Cancelled);

        return { status: 410, error: rLock.error };
      }

      // 3. a part of the resync of all the schools: its job goes on too (a school can take longer than a job without
      // activity is kept); a portal admin cancelled it: the work of this school stops
      if (allSchoolsJob) {
        const rAllSchools = await JobsUtils.updateJob(allSchoolsJob);
        if (rAllSchools.error) {
          await Public.end(innerJob, State.Cancelled);

          return { status: 410, error: rAllSchools.error };
        }
      }

      // 4. read the job; when it can not be read, it is read again the next time
      const rJob = await Public.get(innerJob);
      if (rJob.status === 404) {
        // it does not exist anymore (its school was deleted, with its jobs)
        return rJob;
      }

      const { state, params, modifiedCount } = rJob.value || {};

      // 5. the work has ended
      if (state === State.Success) {
        return { status: 200, value: params?.count || 0 };
      }

      if (state === State.Cancelled) {
        return Private.error(410, `The resync of the ${targetServiceName} was cancelled`);
      }

      if (state === State.Failed) {
        return Private.error(500, `The resync of the ${targetServiceName} failed`);
      }

      // 6. the work goes on
      if (!rJob.error && modifiedCount !== lastModifiedCount) {
        lastModifiedCount = modifiedCount;
        lastModifiedAt = Date.now();
      }

      // 7. the job did not change for too long: the target service was stopped, or it hangs
      if (Date.now() - lastModifiedAt > InactivityTimeout) {
        await Public.end(innerJob, State.Failed);

        return Private.error(504, `The ${targetServiceName} service does not update its job anymore`);
      }
    }
  },
};

module.exports = { ...Public };
