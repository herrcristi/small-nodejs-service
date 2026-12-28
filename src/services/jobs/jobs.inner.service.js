/**
 * Jobs inner service: the inner jobs, and how their parents (a job, or an inner job that has inner jobs) follow them
 *
 * a change of an inner job is done in three steps (put), the example is about the job of jobs.service.js:
 *   names { percentage: 60 }, it was at 20
 *   1. the inner job is written                          names: 60, it gained 40
 *   2. each parent gets its part of what it gained       groups: + 20 (its quota is 50), resync: + 12 (30 of the job)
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
    quota: 1,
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
   * one conditional write of an inner job, when it matches the filter; its percentage never goes back
   * example: names is at 20, { state: 'inprogress', percentage: 60 } -> { ..., percentage: 60, gained: 40 }
   * example: names is at 60, { state: 'inprogress', percentage: 50 } -> { ..., percentage: 60, gained: 0 }
   * returns { status, value: the inner job after the write, with what it gained } or { status, error }: 409 when it does
   *   not match
   */
  writeWhen: async (innerJobs, objID, objInfo, filter, _ctx) => {
    const { percentage = 0, ...info } = objInfo;
    JobsUtils.translate(info, _ctx);

    // the inner job before the write tells what it gained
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
      gained: newPercentage - before.percentage,
    };
    return { status: 200, value: innerJob };
  },

  /**
   * step 1: write a change of an inner job that did not end; its state never goes back
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
   * returns as writeWhen: 409 when it has ended, or when it has inner jobs and the change is not only of its texts
   */
  write: async (innerJobs, objID, objInfo, _ctx) => {
    const { state, ...withoutState } = objInfo;
    const notEnded = { state: { $in: NotEndedStates } };

    // only its texts: also an inner job that has inner jobs
    if (!state) {
      return await Private.writeWhen(innerJobs, objID, objInfo, notEnded, _ctx);
    }

    // its progress: not for an inner job that has inner jobs (it comes from them)
    if (state !== State.Started) {
      return await Private.writeWhen(innerJobs, objID, objInfo, { ...notEnded, hasInnerJobs: false }, _ctx);
    }

    // started: one that did not start; one that did keeps its state
    const notStarted = { state: State.NotStarted, hasInnerJobs: false };
    const r = await Private.writeWhen(innerJobs, objID, objInfo, notStarted, _ctx);
    if (r.status !== 409) {
      return r;
    }
    return await Private.writeWhen(innerJobs, objID, withoutState, { ...notEnded, hasInnerJobs: false }, _ctx);
  },

  /**
   * a change that was refused (409): why, from the inner job as it is now
   * returns { status, value: the inner job } when it ended with the same state (the same change again: its first answer
   *   was lost), or { status, error }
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
    if (objInfo.state !== innerJob.state) {
      return Private.error(409, `The inner job ${objID} has ended: ${innerJob.state}`);
    }
    return { status: 200, value: { ...innerJob, gained: 0 } };
  },

  /**
   * the parents of an inner job, the nearest first
   * returns [{ config, id, jobID, quota }] quota: the part of this parent that the inner job is, in percents
   * example: names -> [{ id: 'groups', quota: 50 }, { id: 'resync', quota: 30 }]; students -> [{ id: 'resync', quota: 40 }]
   */
  getParents: (configs, innerJob) => {
    const { jobID, parentID, quota, jobQuota } = innerJob;
    const job = { config: configs.jobs, id: jobID, jobID, quota: jobQuota };
    if (parentID === jobID) {
      return [job];
    }
    return [{ config: configs.innerJobs, id: parentID, jobID, quota }, job];
  },

  /**
   * step 2: add to the parents their part of what an inner job gained (nothing gained: only an activity); they are in
   * progress once it started; a parent that ended meanwhile is not changed
   * example: names gained 40 -> groups + 20, resync + 12
   * returns { status, value } or { status, error }
   */
  addGained: async (parents, innerJob, _ctx) => {
    const objInfo = innerJob.state === State.NotStarted ? {} : { state: State.InProgress };
    JobsUtils.translate(objInfo, _ctx);

    const calls = parents.map((parent) => {
      const options = {
        filter: { state: { $in: NotEndedStates } },
        inc: { percentage: (innerJob.gained * parent.quota) / 100 },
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
   * two inner jobs that end at the same time: each one is written before the states are read (on the primary), so the
   * last one sees both; the parent is ended once (the write checks that it did not end)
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
   *   when there is no such inner job, 409 when it has ended
   */
  put: async (objID, objInfo, _ctx) => {
    const configs = await JobsDatabase.getConfigs(_ctx);
    const change = JobsUtils.getInnerJobChange(objInfo);

    // 1. write it; the same end again goes on: the parents may have missed the first one
    let r = await Private.write(configs.innerJobs, objID, change, _ctx);
    if (r.status === 409) {
      r = await Private.getRefused(configs.innerJobs, objID, change, _ctx);
    }
    if (r.error) {
      return r;
    }
    const innerJob = r.value;

    // 2. its parents get their part
    const parents = Private.getParents(configs, innerJob);
    const rGained = await Private.addGained(parents, innerJob, _ctx);
    if (rGained.error) {
      return rGained;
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
