/**
 * Jobs inner service: the inner jobs, and how their parents (a job, or an inner job that has inner jobs) follow them
 *
 * a change of an inner job is done in three steps (put), the example is about the job of jobs.service.js:
 *   names { percentage: 60 }, it was at 20
 *   1. the inner job is set                              names: 60, incremented by 40
 *   2. each parent is incremented by its part of it      groups: + 20 (parentQuota 50), resync: + 12 (jobQuota 30)
 *   3. when it ended: each parent whose inner jobs all ended, ends too
 * the other inner jobs are never read to compute a percentage; only step 3 reads the states of the inner jobs of a parent
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const JobsConstants = require('./jobs.constants.js');
const JobsDatabase = require('./jobs.database.js');
const JobsUtils = require('./jobs.utils.js');

const { State, NotEndedStates } = JobsConstants;

const Private = {
  // what a change needs to know of the inner job
  Projection: {
    _id: 0,
    id: 1,
    jobID: 1,
    parentID: 1,
    hasInnerJobs: 1,
    parentQuota: 1,
    jobQuota: 1,
    state: 1,
    percentage: 1,
  },

  /**
   * get error response
   */
  error: (status, msg) => {
    console.log(`\nError: ${msg}`);
    return { status, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * set a change of an inner job, only when it matches the filter; its percentage never goes back
   * example: names is at 20, { state: 'inprogress', percentage: 60 } -> { ..., percentage: 60, percentageInc: 40 }
   * example: names is at 60, { state: 'inprogress', percentage: 50 } -> { ..., percentage: 60, percentageInc: 0 }
   * returns { status, value: the inner job as it is now, with the increment of its percentage (percentageInc) } or
   *   { status, error }: 409 when it does not match the filter (DbOpsUtils.put; put answers the reason instead, see
   *   getRefused)
   */
  setWithFilter: async (innerJobs, objID, objInfo, filter, _ctx) => {
    const { percentage = 0, ...info } = objInfo;
    JobsUtils.translate(info, _ctx);

    // the inner job as it was before tells the increment
    const config = { ...innerJobs, returnDocument: 'before' };
    const options = { filter, max: { percentage } };
    const r = await DbOpsUtils.put(config, objID, info, Private.Projection, _ctx, options);
    if (r.error) {
      return r;
    }

    const before = r.value;
    const newPercentage = Math.max(before.percentage, percentage);
    const innerJob = {
      ...before,
      state: info.state || before.state,
      percentage: newPercentage,
      percentageInc: newPercentage - before.percentage,
    };
    return { status: 200, value: innerJob };
  },

  /**
   * step 1: set a change of an inner job that did not end; its state never goes back
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
   * returns as setWithFilter: 409 when it has ended, or when it has inner jobs and the change is not only of its texts
   */
  set: async (innerJobs, objID, objInfo, _ctx) => {
    const { state, ...withoutState } = objInfo;
    const notEnded = { state: { $in: NotEndedStates } };

    // only its texts: also an inner job that has inner jobs
    if (!state) {
      return await Private.setWithFilter(innerJobs, objID, objInfo, notEnded, _ctx);
    }

    // its progress: not for an inner job that has inner jobs (it comes from them)
    if (state !== State.Started) {
      return await Private.setWithFilter(innerJobs, objID, objInfo, { ...notEnded, hasInnerJobs: false }, _ctx);
    }

    // started: one that did not start; one that did keeps its state
    const notStarted = { state: State.NotStarted, hasInnerJobs: false };
    const r = await Private.setWithFilter(innerJobs, objID, objInfo, notStarted, _ctx);
    if (r.status !== 409) {
      return r;
    }
    return await Private.setWithFilter(innerJobs, objID, withoutState, { ...notEnded, hasInnerJobs: false }, _ctx);
  },

  /**
   * a change that was not set (step 1): why, from the inner job as it is now
   * returns { status, value: the inner job } when there is nothing to change (the same end again, or a progress after a
   *   success), or { status, error }: 400 when its progress comes from its inner jobs, 410 when it was cancelled, 409 when
   *   it has ended otherwise (JobsUtils.getEndedStatus)
   */
  getRefused: async (innerJobs, objID, objInfo, _ctx) => {
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const r = await DbOpsUtils.getOne(innerJobs, objID, Private.Projection, _ctx, primary);
    if (r.error) {
      return r;
    }

    const innerJob = r.value;
    if (objInfo.state && innerJob.hasInnerJobs) {
      return Private.error(400, `The progress of the inner job ${objID} comes from its inner jobs`);
    }
    const status = JobsUtils.getEndedStatus(innerJob.state, objInfo.state);
    if (status !== 200) {
      return Private.error(status, `The inner job ${objID} has ended: ${innerJob.state}`);
    }
    return { status, value: { ...innerJob, percentageInc: 0 } };
  },

  /**
   * the parents of an inner job, the nearest first, each one with its part of the increment of the inner job
   * returns [{ config, id, jobID, percentageInc }]
   * example: names, percentageInc 40 -> [{ id: 'groups', percentageInc: 20 }, { id: 'resync', percentageInc: 12 }]
   * example: students, percentageInc 10 -> [{ id: 'resync', percentageInc: 4 }]
   */
  getParents: (configs, innerJob) => {
    const { jobID, parentID, parentQuota, jobQuota, percentageInc } = innerJob;
    const job = { config: configs.jobs, id: jobID, jobID, percentageInc: (percentageInc * jobQuota) / 100 };
    if (parentID === jobID) {
      return [job];
    }
    const parent = {
      config: configs.innerJobs,
      id: parentID,
      jobID,
      percentageInc: (percentageInc * parentQuota) / 100,
    };
    return [parent, job];
  },

  /**
   * step 2: increment the percentage of the parents by their part (0: only an activity); they are in progress once the
   * inner job started; a parent that ended meanwhile is not changed
   * example: names, percentageInc 40 -> groups + 20, resync + 12
   * returns { status, value } or { status, error }
   */
  incParents: async (parents, innerJob, _ctx) => {
    const objInfo = innerJob.state === State.NotStarted ? {} : { state: State.InProgress };
    JobsUtils.translate(objInfo, _ctx);

    const calls = parents.map((parent) => {
      const options = {
        filter: { state: { $in: NotEndedStates } },
        inc: { percentage: parent.percentageInc },
      };
      return DbOpsUtils.put(parent.config, parent.id, objInfo, { _id: 0, id: 1 }, _ctx, options);
    });
    const results = await Promise.all(calls);

    const failure = results.find((r) => r.error && r.status !== 409);
    return failure || { status: 200, value: true };
  },

  /**
   * step 3, for one parent: end it when all its inner jobs ended, with the state that comes from theirs (getEndState); a
   * success is exactly 100 percent
   * two inner jobs that end at the same time: each one is set before the states are read (on the primary), so the last
   * one sees both; the parent is ended once (its filter: it did not end)
   * returns { status, value: its state, null when it goes on } or { status, error }
   */
  endParent: async (configs, parent, _ctx) => {
    // the states of its inner jobs (at most MaxInnerJobs, read from the index)
    const filter = { filter: { jobID: parent.jobID, parentID: parent.id }, projection: { _id: 0, state: 1 } };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rInnerJobs = await DbOpsUtils.getAll(configs.innerJobs, filter, _ctx, primary);
    if (rInnerJobs.error) {
      return rInnerJobs;
    }
    const states = rInnerJobs.value.map((innerJob) => innerJob.state);
    const state = JobsUtils.getEndState(states);
    if (!state) {
      return { status: 200, value: null };
    }

    // end it
    const objInfo = state === State.Success ? { state, percentage: 100 } : { state };
    JobsUtils.translate(objInfo, _ctx);
    const options = { filter: { state: { $in: NotEndedStates } } };
    const r = await DbOpsUtils.put(parent.config, parent.id, objInfo, { _id: 0, id: 1 }, _ctx, options);
    if (r.error && r.status !== 409) {
      return r;
    }
    console.log(`\n${parent.config.serviceName}: ${parent.id} has ended: ${state}`);
    return { status: 200, value: state };
  },

  /**
   * step 3: an inner job ended: its parents end too, the nearest first, until one that goes on
   * example: names ended -> groups ends when members ended too, then resync when students ended too
   * returns { status, value } or { status, error }
   */
  endParents: async (configs, parents, _ctx) => {
    for (const parent of parents) {
      const r = await Private.endParent(configs, parent, _ctx);
      if (r.error || !r.value) {
        return r;
      }
    }
    return { status: 200, value: true };
  },
};

const Public = {
  /**
   * get all the inner jobs of a job, of both levels
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAll: async (jobID, _ctx, options) => {
    const { innerJobs } = await JobsDatabase.getConfigs(_ctx);
    const filter = { filter: { jobID }, projection: { _id: 0 } };
    return await DbOpsUtils.getAll(innerJobs, filter, _ctx, options);
  },

  /**
   * put: change an inner job, its parents follow it (the three steps at the top of the file)
   * objInfo: { state?, percentage?, titleID?, messageID?, params? } (validated by jobs.service.js)
   * returns { status, value: { id, jobID, state, percentage } the inner job as it is now } or { status, error }: 404
   *   when there is no such inner job, 410 when it was cancelled, 409 when it has ended otherwise
   */
  put: async (objID, objInfo, _ctx) => {
    const configs = await JobsDatabase.getConfigs(_ctx);
    const change = JobsUtils.getInnerJobChange(objInfo);

    // 1. set it; the same end again goes on: the parents may have missed the first one
    let r = await Private.set(configs.innerJobs, objID, change, _ctx);
    if (r.status === 409) {
      r = await Private.getRefused(configs.innerJobs, objID, change, _ctx);
    }
    if (r.error) {
      return r;
    }
    const innerJob = r.value;

    // 2. its parents are incremented by their part
    const parents = Private.getParents(configs, innerJob);
    const rInc = await Private.incParents(parents, innerJob, _ctx);
    if (rInc.error) {
      return rInc;
    }

    // 3. it ended: its parents may end too
    if (JobsUtils.isEnded(innerJob.state)) {
      const rEnd = await Private.endParents(configs, parents, _ctx);
      if (rEnd.error) {
        return rEnd;
      }
    }

    // success
    const { percentage } = JobsUtils.getAnswer(innerJob);
    return { status: 200, value: { id: objID, jobID: innerJob.jobID, state: innerJob.state, percentage } };
  },

  /**
   * end a job with everything in it that did not end: the inner jobs without inner jobs take this state, then the others
   * and the job take theirs from them (a job that is cancelled after one of its inner jobs failed is failed)
   * a job that was ended only in part (the process stopped) can be ended again
   * example: resync, 'cancelled' -> students, names, members are cancelled, then groups, then resync
   * state: cancelled or failed
   * returns { status, value: the state of the job } or { status, error }
   */
  endJob: async (jobID, state, _ctx) => {
    const configs = await JobsDatabase.getConfigs(_ctx);
    const notEnded = { jobID, state: { $in: NotEndedStates } };

    // students, names, members
    const objInfo = JobsUtils.translate({ state }, _ctx);
    const lastFilter = { filter: { ...notEnded, hasInnerJobs: false } };
    const rLast = await DbOpsUtils.putAll(configs.innerJobs, lastFilter, objInfo, _ctx);
    if (rLast.error) {
      return rLast;
    }

    // groups, then resync
    const parentsFilter = { filter: { ...notEnded, hasInnerJobs: true }, projection: { _id: 0, id: 1 } };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rParents = await DbOpsUtils.getAll(configs.innerJobs, parentsFilter, _ctx, primary);
    if (rParents.error) {
      return rParents;
    }
    for (const { id } of rParents.value) {
      const rParent = await Private.endParent(configs, { config: configs.innerJobs, id, jobID }, _ctx);
      if (rParent.error) {
        return rParent;
      }
    }
    return await Private.endParent(configs, { config: configs.jobs, id: jobID, jobID }, _ctx);
  },
};

module.exports = { ...Public };
