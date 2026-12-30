/**
 * Resync jobs service: the jobs of the calls to the target services (see ResyncTargetsService)
 *
 * a target service answers a call before its work, and updates an inner job until the work ends; the resync service
 * creates the job, and reads it until its end
 * - the resync of all the references of a school has one job, with an inner job for each target service; the admins see
 *   it on the Jobs page
 * - the resync of all the schools has one job too, that the portal admins see (postAllSchools): it has an inner job for
 *   each school, and this one has an inner job for each target service
 * - the failed notifications have a job for each call, that the admins do not see (isInternal); a resync that is done
 *   again for the services that failed too
 *
 * innerJob: { id, jobID, targetServiceName, _ctx }
 *   id: the inner job that the target service updates, jobID: the job it is in
 *   _ctx: the context of the job, it is in the school, or in the Portal School when a portal admin asked for it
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
   * the inner jobs of some target services, for the post of their job
   * example: ['users', 'students'] -> [{ titleID: 'jobs.resync.users' }, { titleID: 'jobs.resync.students' }]
   */
  getInnerJobsToPost: (targetServicesNames) => {
    return targetServicesNames.map((name) => ({ titleID: `jobs.resync.${name}` }));
  },

  /**
   * the inner jobs that were created for some target services
   * jobID: the job they are in, createdJobs: [{ id }] the jobs service answers them in the same order
   * returns [innerJob]
   */
  getInnerJobs: (jobID, createdJobs, targetServicesNames, _ctx) => {
    return createdJobs.map(({ id }, index) => {
      return { id, jobID, targetServiceName: targetServicesNames[index], _ctx };
    });
  },

  /**
   * post a job
   * jobInfo: { titleID, messageID?, params?, isInternal?, innerJobs }
   * returns { status, value: { id, innerJobs } } or { status, error }; it never throws
   */
  postJob: async (jobInfo, _ctx) => {
    let r = null;
    try {
      r = await JobsRest.post({ jobType: ResyncConstants.Type, ...jobInfo }, _ctx);
    } catch (e) {
      // the jobs service is in the same process and it has thrown: a failure like the others
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not created: ${r.status} ${r.error.message}`);
    }

    return r;
  },

  /**
   * end a job or an inner job, or change its message
   * jobInfo: { state?, messageID?, params? }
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
      console.log(`\n${ResyncConstants.ServiceName}: the job was not changed: ${r.status} ${r.error.message}`);
    }
  },
};

const Public = {
  /**
   * post the job of the resync of all the references of a school
   * school: { id, name }, targetServicesNames: the services that are called, in their order
   * _ctx: the context of who asked for the resync
   * options: { isInternal? } true: the admins do not see it
   * returns { status, value: { id, innerJobs: [innerJob] } } or { status, error }
   * example: targetServicesNames: ['users', 'students']
   *   value: { id: 'J1', innerJobs: [{ id: 'J2', targetServiceName: 'users', ... }, { id: 'J3', ... }] }
   */
  post: async (school, targetServicesNames, _ctx, options = null) => {
    const jobInfo = {
      titleID: 'jobs.resync',
      params: { school: school.name },
      innerJobs: Private.getInnerJobsToPost(targetServicesNames),
    };
    if (options?.isInternal) {
      jobInfo.isInternal = true;
    }

    const r = await Private.postJob(jobInfo, _ctx);
    if (r.error) {
      return r;
    }

    const { id, innerJobs } = r.value;
    return { status: 201, value: { id, innerJobs: Private.getInnerJobs(id, innerJobs, targetServicesNames, _ctx) } };
  },

  /**
   * if a resync of all the schools is in progress
   * _ctx: the context of a portal admin, the job is in the Portal School
   * returns { status, value: true or false } or { status, error }
   */
  isAllSchoolsJobInProgress: async (_ctx) => {
    // a job whose process has stopped is not in the list: the jobs service cancels a job without activity
    const states = JobsRest.Constants.NotEndedStates.join(',');
    const queryParams = `titleID=${ResyncConstants.AllSchoolsTitleID}&state=${states}&projection=id&limit=1`;

    const r = await JobsRest.getAll(queryParams, _ctx);
    return r.error ? r : { status: 200, value: r.value.length > 0 };
  },

  /**
   * post the job of the resync of all the schools, or of a part of them (a job has at most MaxInnerJobs schools)
   * schools: [{ id, name, targetServicesNames }] targetServicesNames: the services that are called, in their order
   * part, partsCount: which part it is, from 1; it is shown only when there are several
   * _ctx: the context of the portal admin who asked for it
   * returns { status, value: { id, schoolsJobs: [{ id, schoolID, innerJobs: [innerJob] }] } } or { status, error }
   * example: the schools North and South
   *   J1 Resync of the references of all the schools
   *     J2 School 'North'
   *       J3 Users, J4 Students
   *     J5 School 'South'
   *       J6 Users, J7 Students
   *   value: { id: 'J1', schoolsJobs: [{ id: 'J2', schoolID: 'north', innerJobs: [J3, J4] }, { id: 'J5', ... }] }
   */
  postAllSchools: async (schools, part, partsCount, _ctx) => {
    // 1. an inner job for each school, with its own inner jobs
    const innerJobs = schools.map(({ name, targetServicesNames }) => {
      return {
        titleID: 'jobs.resync.school',
        params: { school: name },
        innerJobs: Private.getInnerJobsToPost(targetServicesNames),
      };
    });

    // 2. the job
    const jobInfo = { titleID: ResyncConstants.AllSchoolsTitleID, innerJobs };
    if (partsCount > 1) {
      jobInfo.messageID = 'jobs.resync.all.part';
      jobInfo.params = { part, count: partsCount };
    }

    const r = await Private.postJob(jobInfo, _ctx);
    if (r.error) {
      return r;
    }

    // 3. the inner jobs are answered in the same order as the schools
    const { id: jobID } = r.value;
    const schoolsJobs = r.value.innerJobs.map((schoolJob, index) => {
      const { id: schoolID, targetServicesNames } = schools[index];
      return {
        id: schoolJob.id,
        schoolID,
        innerJobs: Private.getInnerJobs(jobID, schoolJob.innerJobs, targetServicesNames, _ctx),
      };
    });

    return { status: 201, value: { id: jobID, schoolsJobs } };
  },

  /**
   * end the job of a school that could not be resynced, in the resync of all the schools; it never throws
   * schoolJob: one of the schoolsJobs of postAllSchools
   * status: why; 404: the school was deleted meanwhile, there is nothing to do, so it is not a failure
   *   409: another work on the school is in progress, others: a failure
   */
  endSchoolJob: async (schoolJob, status) => {
    const { id, innerJobs } = schoolJob;

    // 1. why, on the school; before step 2, that ends it
    const messageID = ResyncConstants.SchoolMessages[status];
    if (messageID) {
      await Private.endJob(id, { messageID }, innerJobs[0]._ctx);
    }

    // 2. its state comes from its inner jobs
    const state = status === 404 ? State.Success : State.Failed;
    await Public.endAll(innerJobs, state);
  },

  /**
   * post the job of a call for some failed notifications; the admins do not see it
   * returns { status, value: innerJob } or { status, error }
   */
  postInternal: async (targetServiceName, _ctx) => {
    const jobInfo = {
      titleID: 'jobs.resync.notifications',
      isInternal: true,
      innerJobs: Private.getInnerJobsToPost([targetServiceName]),
    };

    const r = await Private.postJob(jobInfo, _ctx);
    if (r.error) {
      return r;
    }

    const [innerJob] = Private.getInnerJobs(r.value.id, r.value.innerJobs, [targetServiceName], _ctx);
    return { status: 201, value: innerJob };
  },

  /**
   * get the inner job as it is now
   * returns { status, value: { state, params, modifiedCount } } or { status, error }; it never throws
   *   modifiedCount: increased by each update of the target service, also when nothing is different
   */
  get: async (innerJob) => {
    let r = null;
    try {
      // only this inner job: the job of all the schools has hundreds
      const projection = { state: 1, params: 1, modifiedCount: 1 };
      r = await JobsRest.getOne(innerJob.id, projection, innerJob._ctx);
    } catch (e) {
      r = { status: 500, error: { message: e.message, error: e } };
    }
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: the job was not read: ${r.status} ${r.error.message}`);
    }

    return r;
  },

  /**
   * end the inner job of a work that is not done, or not waited anymore: a work that still runs stops at its next
   * update of the job
   * state: 'failed', or 'success' when there was nothing to do
   * it never throws
   */
  end: async (innerJob, state) => {
    const { success, failed } = ResyncConstants.JobMessages;
    const texts = state === State.Success ? { messageID: success, params: { count: 0 } } : { messageID: failed };
    await Private.endJob(innerJob.id, { state, ...texts }, innerJob._ctx);
  },

  /**
   * end some inner jobs, see end; the ones that have already ended do not change
   */
  endAll: async (innerJobs, state) => {
    for (const innerJob of innerJobs) {
      await Public.end(innerJob, state);
    }
  },

  /**
   * wait until the target service ends its work
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lockSchool)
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
      // 1. wait 0.2 s, then 0.4 s, 0.6 s, ..., and 5 s from then on
      await CommonUtils.sleep(Math.min(readCount * PollInterval, MaxPollInterval));

      // 2. keep the school locked; another process has it now: it does the rest of the work, and the whole job is
      // cancelled
      const rLock = await ResyncSchoolsService.extendSchoolLock(lockedSchool, _ctx);
      if (rLock.error) {
        await Private.endJob(innerJob.jobID, { state: State.Cancelled }, innerJob._ctx);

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
