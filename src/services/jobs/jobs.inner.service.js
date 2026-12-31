/**
 * Jobs inner service: the inner jobs, and how their parents (a job, or an inner job that has inner jobs) follow them
 *
 * a change of an inner job is done in two steps (put), the example is about the job of jobs.service.js:
 *   names { percentage: 60 }, it was at 20
 *   1. the inner job is set                              names: 60
 *   2. each parent is set from its inner jobs, the       groups: 30 (names 60, members 0)
 *      nearest first: its percentage and its state       resync: 18 (students 0, groups 30)
 * a parent is always set from all its inner jobs as they are now, never incremented: a step that was missed (the process
 * stopped after step 1) is repaired by the next change, and several callers at the same time give the right percentage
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
   * set a change of an inner job, only when it matches the filter; its percentage never goes back (max)
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
   * example: names is at 20, { state: 'inprogress', percentage: 60 } -> names is at 60
   * example: names is at 60, { state: 'inprogress', percentage: 50 } -> names is still at 60
   * returns { status, value: the inner job as it is now } or { status, error }: 409 when it does not match the filter
   *   (DbOpsUtils.put; put answers the reason instead, see getRefused)
   */
  setWithFilter: async (innerJobs, objID, objInfo, filter, _ctx) => {
    const { percentage = 0, ...info } = objInfo;
    JobsUtils.translate(info, _ctx);

    const options = { filter, max: { percentage } };
    return await DbOpsUtils.put(innerJobs, objID, info, Private.Projection, _ctx, options);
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
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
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

    return { status, value: innerJob };
  },

  /**
   * the parents of an inner job, the nearest first
   * returns [{ config, id, jobID }]
   * example: names -> [{ id: 'groups' }, { id: 'resync' }]; students -> [{ id: 'resync' }]
   */
  getParents: (configs, innerJob) => {
    const { jobID, parentID } = innerJob;
    const job = { config: configs.jobs, id: jobID, jobID };
    if (parentID === jobID) {
      return [job];
    }

    return [{ config: configs.innerJobs, id: parentID, jobID }, job];
  },

  /**
   * step 2, for one parent: set its percentage and its state from its inner jobs as they are now (getParentChange); it is
   * an activity of the parent also when they are the same; a parent that has ended is not changed
   * several callers at the same time: each one sets its inner job, then reads all of them (on the primary), so the last
   * one sees every change; the others have older values, so smaller ones, which never take the parent back (max)
   * returns { status, value: { state?, percentage } } or { status, error }
   */
  setParent: async (configs, parent, _ctx) => {
    // its inner jobs (at most MaxInnerJobs)
    const filter = {
      filter: { jobID: parent.jobID, parentID: parent.id },
      projection: { _id: 0, state: 1, percentage: 1, parentQuota: 1 },
    };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rInnerJobs = await DbOpsUtils.getAll(configs.innerJobs, filter, _ctx, primary);
    if (rInnerJobs.error) {
      return rInnerJobs;
    }
    const change = JobsUtils.getParentChange(rInnerJobs.value);

    // set it (409: it has ended)
    const { percentage, ...info } = change;
    JobsUtils.translate(info, _ctx);
    const options = { filter: { state: { $in: NotEndedStates } }, max: { percentage } };
    const r = await DbOpsUtils.put(parent.config, parent.id, info, { _id: 0, id: 1 }, _ctx, options);
    if (r.error && r.status !== 409) {
      return r;
    }

    return { status: 200, value: change };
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
   * get one: an inner job, without its own inner jobs
   * projection: its fields, all by default
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    const { innerJobs } = await JobsDatabase.getConfigs(_ctx);
    const r = await DbOpsUtils.getOne(innerJobs, objID, { ...projection, _id: 0 }, _ctx);
    return r.error ? r : { ...r, value: JobsUtils.getProjectedJob(r.value) };
  },

  /**
   * put: change an inner job, its parents follow it (the two steps at the top of the file)
   * objInfo: { state?, percentage?, titleID?, messageID?, params? } (validated by jobs.service.js)
   * returns { status, value: { id, jobID, state, percentage } the inner job as it is now } or { status, error }: 404
   *   when there is no such inner job, 410 when it was cancelled, 409 when it has ended otherwise
   */
  put: async (objID, objInfo, _ctx) => {
    const configs = await JobsDatabase.getConfigs(_ctx);
    const change = JobsUtils.getInnerJobChange(objInfo);

    // 1. set it; when there is nothing to change it goes on: the parents may have missed the change
    let r = await Private.set(configs.innerJobs, objID, change, _ctx);
    if (r.status === 409) {
      r = await Private.getRefused(configs.innerJobs, objID, change, _ctx);
    }
    if (r.error) {
      return r;
    }
    const innerJob = r.value;

    // 2. its parents, the nearest first: the job needs the percentage of groups
    const parents = Private.getParents(configs, innerJob);
    for (const parent of parents) {
      const rParent = await Private.setParent(configs, parent, _ctx);
      if (rParent.error) {
        return rParent;
      }
    }

    // success
    const { percentage } = JobsUtils.getProjectedJob(innerJob);
    return { status: 200, value: { id: objID, jobID: innerJob.jobID, state: innerJob.state, percentage } };
  },

  /**
   * end a job with everything in it that did not end: the inner jobs without inner jobs take this state, then the others
   * and the job take theirs from them (a job that is cancelled after one of its inner jobs failed is failed)
   * a job that was ended only in part (the process stopped) can be ended again
   * example: resync, 'cancelled' -> students, names, members are cancelled, then groups, then resync
   * state: cancelled or failed
   * returns { status, value: { state, percentage } of the job } or { status, error }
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
      const rParent = await Private.setParent(configs, { config: configs.innerJobs, id, jobID }, _ctx);
      if (rParent.error) {
        return rParent;
      }
    }

    return await Private.setParent(configs, { config: configs.jobs, id: jobID, jobID }, _ctx);
  },
};

module.exports = { ...Public };
