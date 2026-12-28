/**
 * Jobs service
 *
 * a job follows a work done by another service (its caller): the caller creates the job, does the work and updates the
 * job; the jobs service does no work itself
 *
 * the layers: a job, its inner jobs (at least one), and the inner jobs of an inner job (optional). The jobs are in one
 * collection, the inner jobs of both levels in another one. The examples of this file are about this job:
 *   resync
 *     students (quota 40)
 *     groups   (quota 60)
 *       names    (quota 50, so 30 of the job)
 *       members  (quota 50, so 30 of the job)
 *
 * - the caller updates only the inner jobs that have no inner jobs (students, names, members); the percentage and the
 *   state of the others (groups, resync) come from them
 * - an update writes the inner job and adds what it gained to its parents, each by its id: the other inner jobs are not
 *   read. Only when an inner job ends, the states of the inner jobs of its parent are asked, to know if it ends too
 * - the percentage and the state never go back; an update that would take them back changes nothing, but it counts as
 *   an activity of the job (its modifiedCount and its lastModifiedTimestamp)
 * - a job without activity for InactivityTimeout is cancelled, when somebody looks at it: a job is in the collection of
 *   its school, so a timer would ask the collection of every school each minute, for almost never a job
 */

const Joi = require('joi');

const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const JobsConstants = require('./jobs.constants.js');
const JobsDatabase = require('./jobs.database.js');

const { State, NotEndedStates } = JobsConstants;

/**
 * validation
 */
const Utils = {
  /**
   * the quotas of the inner jobs of the same parent: every one has its quota (100 in all), or none has (they share the
   * parent equally)
   * example: [40, 60] or [] -> accepted; [40] or [40, 40] -> refused
   */
  checkQuotas: (innerJobs, helpers) => {
    const quotas = innerJobs.map((innerJob) => innerJob.quota).filter((quota) => quota !== undefined);
    if (!quotas.length) {
      return innerJobs;
    }

    const total = quotas.reduce((sum, quota) => sum + quota, 0);
    if (quotas.length !== innerJobs.length || Math.round(total) !== 100) {
      return helpers.message('{{#label}} must have the quota of every inner job, 100 in all, or no quota');
    }
    return innerJobs;
  },

  /**
   * the schema of the inner jobs of a parent (at least one)
   * keys: the fields of an inner job
   */
  getInnerJobsSchema: (keys) => {
    return Joi.array().items(Joi.object().keys(keys)).min(1).max(JobsConstants.MaxInnerJobs).custom(Utils.checkQuotas);
  },
};

const Schema = {
  Name: Joi.string().trim().min(1).max(128).required(), // without the spaces around it (only spaces: refused)
  Quota: Joi.number().greater(0).max(100), // the part of its parent that an inner job is, in percents
  Percentage: Joi.number().min(0).max(100),
};

const Validators = {
  Get: {
    filter: ['id', 'name', 'state', 'createdTimestamp'],
    sort: { createdTimestamp: -1 },
  },

  // a job has at least one inner job; an inner job of the second level has none
  Post: Joi.object().keys({
    name: Schema.Name,
    innerJobs: Utils.getInnerJobsSchema({
      name: Schema.Name,
      quota: Schema.Quota,
      innerJobs: Utils.getInnerJobsSchema({ name: Schema.Name, quota: Schema.Quota }),
    }).required(),
  }),

  PutProgress: Joi.object()
    .keys({
      state: Joi.string().valid(State.Started, State.InProgress, State.Success, State.Cancelled, State.Failed),
      percentage: Schema.Percentage,
    })
    .min(1), // a change has at least one field

  PutState: Joi.object().keys({
    state: Joi.string().valid(State.Cancelled, State.Failed).required(),
  }),
};

const Private = {
  JobProjection: {
    _id: 0,
    id: 1,
    type: 1,
    name: 1,
    state: 1,
    percentage: 1,
    createdTimestamp: 1,
    lastModifiedTimestamp: 1,
    modifiedCount: 1,
  },

  /**
   * config of the jobs
   * returns { serviceName, collection, maxTimeMS }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: JobsConstants.ServiceName,
      collection: await JobsDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
    return config;
  },

  /**
   * config of the inner jobs
   * returns { serviceName, collection, maxTimeMS }
   */
  getInnerJobsConfig: async (_ctx) => {
    const config = {
      serviceName: JobsConstants.InnerJobsName,
      collection: await JobsDatabase.innerJobsCollection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
    return config;
  },

  /**
   * get error response
   */
  error: (status, msg) => {
    console.log(`\nError: ${msg}`);
    return { status, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * get error response for missing tenant
   */
  errorNoTenant: (_ctx) => {
    return Private.error(400, 'Missing tenant');
  },

  /**
   * if a job did not end yet
   */
  isNotEnded: (job) => NotEndedStates.includes(job.state),

  /**
   * the percentage as it is answered: with two decimals (the sum of many parts is not exact)
   * example: 33.333333333333336 -> 33.33; 100.00000000000001 -> 100
   */
  roundPercentage: (percentage) => {
    return Math.round(percentage * 100) / 100;
  },

  /**
   * the inner jobs of a parent as they are saved, each one followed by its own inner jobs; without a quota they share
   * the parent equally
   * parent: { id, jobQuota } the part of the job that the parent is (100: the job itself)
   * example: resync ({ id: 'resync', jobQuota: 100 }) ->
   *   students { parentID: 'resync', quota: 40, jobQuota: 40 }, groups { parentID: 'resync', quota: 60, jobQuota: 60 },
   *   names { parentID: 'groups', quota: 50, jobQuota: 30 }, members { parentID: 'groups', quota: 50, jobQuota: 30 }
   */
  getInnerJobsToPost: (jobID, parent, innerJobs, expiresAt) => {
    const innerJobsToPost = [];
    innerJobs.forEach((innerJob, position) => {
      const quota = innerJob.quota ?? 100 / innerJobs.length;
      const objInfo = {
        id: CommonUtils.uuidc(),
        type: JobsConstants.InnerJobType,
        name: innerJob.name,
        jobID,
        parentID: parent.id,
        position, // the order among the inner jobs of the parent
        hasInnerJobs: !!innerJob.innerJobs,
        quota, // the part of its parent, in percents
        jobQuota: (parent.jobQuota * quota) / 100, // the part of the whole job, in percents
        state: State.NotStarted,
        percentage: 0,
        expiresAt,
      };
      const nextLevel = Private.getInnerJobsToPost(jobID, objInfo, innerJob.innerJobs || [], expiresAt);
      innerJobsToPost.push(objInfo, ...nextLevel);
    });
    return innerJobsToPost;
  },

  /**
   * a job as it is answered, with its inner jobs in it
   * innerJobs: all the inner jobs of the job, of both levels, in any order
   * example: resync -> { ...resync, innerJobs: [students, { ...groups, innerJobs: [names, members] }] }
   */
  getJobWithInnerJobs: (job, innerJobs) => {
    // the inner jobs of each parent: { resync: [students, groups], groups: [names, members] }
    const sortedInnerJobs = [...innerJobs].sort((a, b) => a.position - b.position);
    const innerJobsByParent = Map.groupBy(sortedInnerJobs, (innerJob) => innerJob.parentID);

    return Private.addInnerJobs(job, innerJobsByParent);
  },

  /**
   * a job or an inner job as it is answered, with its inner jobs in it (see getJobWithInnerJobs)
   */
  addInnerJobs: (parent, innerJobsByParent) => {
    const projection = { ...Private.JobProjection };
    const isInnerJob = parent.type === JobsConstants.InnerJobType;
    if (isInnerJob) {
      projection.quota = 1;
    }
    const value = CommonUtils.getProjectedObj(parent, projection);
    value.percentage = Private.roundPercentage(value.percentage);

    const innerJobs = innerJobsByParent.get(parent.id);
    if (innerJobs) {
      value.innerJobs = innerJobs.map((innerJob) => Private.addInnerJobs(innerJob, innerJobsByParent));
    }
    return value;
  },

  /**
   * the state of a parent from the states of its inner jobs: it ends when all of them ended
   * example: ['success', 'inprogress'] -> null (not ended); ['success'] -> 'success';
   *   ['success', 'cancelled'] -> 'cancelled'; ['cancelled', 'failed'] -> 'failed' (failed is stronger)
   * states: the different states of the inner jobs
   */
  getEndState: (states) => {
    if (states.some((state) => NotEndedStates.includes(state))) {
      return null;
    }
    if (states.includes(State.Failed)) {
      return State.Failed;
    }
    // no inner jobs at all (they were removed): nothing succeeded
    if (states.includes(State.Cancelled) || !states.length) {
      return State.Cancelled;
    }
    return State.Success;
  },

  /**
   * write the progress of an inner job, in one database call: the percentage only when it is greater, the state only
   * when it is not further already; every write counts itself (modifiedCount), also one that changes nothing else
   * returns { status, value: the inner job before the write } or { status, error }: 409 when it ended, or when it has
   * inner jobs
   */
  writeProgress: async (objID, state, percentage, _ctx) => {
    const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
    const config = { ...innerJobsConfig, returnDocument: 'before' };
    const projection = { _id: 0, id: 1, jobID: 1, parentID: 1, quota: 1, jobQuota: 1, state: 1, percentage: 1 };

    // the states from which it can go to this one: started only from the ones before it, the others from every state
    // that is not an end
    const statesBefore = state === State.Started ? [State.NotStarted, State.Started] : NotEndedStates;
    const r = await DbOpsUtils.put(config, objID, { state }, projection, _ctx, {
      filter: { hasInnerJobs: false, state: { $in: statesBefore } },
      max: { percentage },
    });
    if (r.status !== 409 || state !== State.Started) {
      return r;
    }

    // started, but it is in progress already: its state stays, only the activity is counted
    return await DbOpsUtils.put(config, objID, {}, projection, _ctx, {
      filter: { hasInnerJobs: false, state: State.InProgress },
    });
  },

  /**
   * a progress that was refused (409): why, from the inner job as it is now
   * returns { status: 200, value: the inner job } when it ended with the same state (the same update was done before and
   * its answer was lost: the caller sent it again), or { status, error }
   */
  getRefusedProgress: async (objID, state, _ctx) => {
    const config = await Private.getInnerJobsConfig(_ctx);
    const projection = { _id: 0, id: 1, jobID: 1, parentID: 1, state: 1, percentage: 1, hasInnerJobs: 1 };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const r = await DbOpsUtils.getOne(config, objID, projection, _ctx, primary);
    if (r.error) {
      return r;
    }

    const innerJob = r.value;
    if (innerJob.hasInnerJobs) {
      return Private.error(400, `The progress of the inner job ${objID} comes from its inner jobs`);
    }
    if (innerJob.state !== state) {
      return Private.error(409, `The inner job ${objID} has ended: ${innerJob.state}`);
    }
    return { status: 200, value: innerJob };
  },

  /**
   * add to a parent (a job or an inner job) what one of its inner jobs gained: it is in progress, and it had an activity
   * gained: percents of the parent, 0 for an update that changed nothing
   * returns { status, value } or { status, error }; a parent that ended meanwhile is not changed
   */
  addProgress: async (config, parentID, gained, _ctx) => {
    const r = await DbOpsUtils.put(config, parentID, { state: State.InProgress }, { _id: 0, id: 1 }, _ctx, {
      filter: { state: { $in: NotEndedStates } },
      inc: { percentage: gained },
    });
    if (r.status === 409) {
      console.log(`\n${JobsConstants.ServiceName}: ${parentID} has ended, the progress of its inner job is not added`);
      return { status: 200, value: false };
    }
    return r;
  },

  /**
   * add to the parents of an inner job what it gained
   * innerJob: { jobID, parentID, quota, jobQuota }, gained: percents of the inner job
   * example: names goes from 20 to 60, it gained 40: groups gets 20 (its quota is 50), resync gets 12 (30 of the job)
   */
  addProgressToParents: async (innerJob, gained, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const calls = [Private.addProgress(config, innerJob.jobID, (gained * innerJob.jobQuota) / 100, _ctx)];

    // an inner job of the second level: the inner job that has it too
    if (innerJob.parentID !== innerJob.jobID) {
      const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
      calls.push(Private.addProgress(innerJobsConfig, innerJob.parentID, (gained * innerJob.quota) / 100, _ctx));
    }

    const results = await Promise.all(calls);
    return results.find((r) => r.error) || { status: 200, value: true };
  },

  /**
   * end a parent (a job or an inner job) when all its inner jobs ended; its state comes from theirs (getEndState), and
   * its percentage is exactly 100 when it is a success
   * two inner jobs that end at the same time: each one is written before the states are read (on the primary), so the
   * last one sees both; the parent is ended once (the write checks that it did not end)
   * jobID: the job in which the parent is (the same id for the job itself: the filter uses the index of both)
   * returns { status, value: its state, null when it did not end } or { status, error }
   */
  endParent: async (config, jobID, parentID, _ctx) => {
    const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const filter = { filter: { jobID, parentID } };
    const rStates = await DbOpsUtils.getAllValues(innerJobsConfig, 'state', filter, _ctx, primary);
    if (rStates.error) {
      return rStates;
    }

    const state = Private.getEndState(rStates.value);
    if (!state) {
      return { status: 200, value: null };
    }

    const objInfo = state === State.Success ? { state, percentage: 100 } : { state };
    const r = await DbOpsUtils.put(config, parentID, objInfo, { _id: 0, id: 1 }, _ctx, {
      filter: { state: { $in: NotEndedStates } },
    });
    if (r.error && r.status !== 409) {
      return r;
    }
    console.log(`\n${JobsConstants.ServiceName}: ${parentID} has ended: ${state}`);
    return { status: 200, value: state };
  },

  /**
   * an inner job ended: its parents end too when it was the last one
   * example: names ended -> groups ends when members ended too, then resync when students ended too
   * innerJob: { jobID, parentID }
   */
  endParents: async (innerJob, _ctx) => {
    if (innerJob.parentID !== innerJob.jobID) {
      const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
      const r = await Private.endParent(innerJobsConfig, innerJob.jobID, innerJob.parentID, _ctx);
      if (r.error || !r.value) {
        return r;
      }
    }

    const config = await Private.getConfig(_ctx);
    return await Private.endParent(config, innerJob.jobID, innerJob.jobID, _ctx);
  },

  /**
   * end a job with everything in it that did not end: the inner jobs without inner jobs take this state, the others and
   * the job take theirs from them (a job that is cancelled after one of its inner jobs failed is failed)
   * a job that was ended only in part (the process stopped) can be ended again
   * state: cancelled or failed
   * returns { status, value: the state of the job } or { status, error }
   */
  endJob: async (jobID, state, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
    const filter = { jobID, state: { $in: NotEndedStates } };

    // students, names, members
    const r = await DbOpsUtils.putAll(innerJobsConfig, { filter: { ...filter, hasInnerJobs: false } }, { state }, _ctx);
    if (r.error) {
      return r;
    }

    // groups
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const parentsFilter = { filter: { ...filter, hasInnerJobs: true }, projection: { _id: 0, id: 1 } };
    const rParents = await DbOpsUtils.getAll(innerJobsConfig, parentsFilter, _ctx, primary);
    if (rParents.error) {
      return rParents;
    }
    for (const parent of rParents.value) {
      const rParent = await Private.endParent(innerJobsConfig, jobID, parent.id, _ctx);
      if (rParent.error) {
        return rParent;
      }
    }

    // resync
    return await Private.endParent(config, jobID, jobID, _ctx);
  },

  /**
   * the time before which the last activity of a job is too old
   */
  getInactiveSince: () => {
    return new Date(Date.now() - JobsConstants.InactivityTimeout).toISOString();
  },

  /**
   * if a job did not end and has no activity for too long
   */
  isInactive: (job) => {
    return Private.isNotEnded(job) && job.lastModifiedTimestamp < Private.getInactiveSince();
  },

  /**
   * cancel a job without activity
   * the job is checked again by a write (another pod may have found it too, or its caller may go on), which is its last
   * activity: if this process stops before the job is cancelled, it is found again after the next timeout
   * returns { status, value: true when it was cancelled } or { status, error }
   */
  cancelInactive: async (jobID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = { state: { $in: NotEndedStates }, lastModifiedTimestamp: { $lt: Private.getInactiveSince() } };
    const r = await DbOpsUtils.put(config, jobID, {}, { _id: 0, id: 1 }, _ctx, { filter });
    if (r.status === 409) {
      return { status: 200, value: false };
    }
    if (r.error) {
      return r;
    }

    console.log(`\n${JobsConstants.ServiceName}: ${jobID} has no activity for too long, it is cancelled`);
    const rEnd = await Private.endJob(jobID, State.Cancelled, _ctx);
    return rEnd.error ? rEnd : { status: 200, value: true };
  },

  /**
   * cancel the jobs of the school without activity, before they are listed; a failure is logged and the list is still
   * given
   * returns true when a job was cancelled
   */
  cancelAllInactive: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = { state: { $in: NotEndedStates }, lastModifiedTimestamp: { $lt: Private.getInactiveSince() } };
    const rJobs = await DbOpsUtils.getAll(config, { filter, projection: { _id: 0, id: 1 } }, _ctx);
    if (rJobs.error) {
      console.log(`\n${JobsConstants.ServiceName}: failed to get the inactive jobs: ${rJobs.error.message}`);
      return false;
    }

    let cancelled = false;
    for (const job of rJobs.value) {
      const r = await Private.cancelInactive(job.id, _ctx);
      if (r.error) {
        console.log(`\n${JobsConstants.ServiceName}: failed to cancel the inactive job ${job.id}: ${r.error.message}`);
        continue;
      }
      cancelled ||= r.value;
    }
    return cancelled;
  },

  /**
   * schools notification: a school that was deleted (only a portal admin deletes one) loses its jobs: the collections of
   * the school are dropped; the other changes of a school change nothing here
   * example: { serviceName: 'schools', removed: [{ id: 'school1' }] } -> jobs_school1 and jobs-inner_school1 are dropped
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value: true when a collection was dropped } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    let dropped = false;
    let failure = null; // the first failure (the next schools are still done)
    for (const school of notification[NotificationsUtils.Constants.Notification.Removed] || []) {
      console.log(`\n${JobsConstants.ServiceName}: drop the jobs of the deleted school ${school.id}`);
      const r = await JobsDatabase.drop({ ..._ctx, tenantID: school.id });
      if (r.error) {
        console.log(`\n${JobsConstants.ServiceName}: failed to drop the jobs of ${school.id}: ${r.error.message}`);
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }
    return failure || { status: 200, value: dropped };
  },
};

const Public = {
  /**
   * init
   */
  init: async () => {},

  /**
   * get all for a request: the jobs, without their inner jobs
   * req: { query }
   * options: { readPreference? } the options of the read asked by a calling service (in its token), optional
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllForReq: async (req, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // convert query to mongo build filter: { filter, projection, limit, skip, sort }
    const rf = await RestApiUtils.buildFilterFromReq(req, Validators.Get, _ctx);
    if (rf.error) {
      return rf;
    }
    const filter = rf.value;

    // get all
    const r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // get corresponding count
    const rCount = await Public.getAllCount(filter, _ctx, options);
    if (rCount.error) {
      return rCount;
    }

    // success
    const metaInfo = RestApiUtils.getMetaInfo(filter, rCount.value, _ctx);
    return {
      status: metaInfo.status,
      value: {
        data: r.value,
        meta: metaInfo.meta,
      },
    };
  },

  /**
   * get all: the jobs, without their inner jobs; the ones without activity are cancelled first
   * filter: { filter?, projection?, limit?, skip?, sort? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAll: async (filter, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // the jobs that were just cancelled are read on the primary
    const cancelled = await Private.cancelAllInactive(_ctx);
    const readOptions = cancelled ? { ...options, readPreference: DbOpsUtils.Constants.ReadPrimary } : options;

    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.getAll(config, filter, _ctx, readOptions);
    if (r.error) {
      return r;
    }

    // expiresAt is only for the database
    const jobs = r.value.map(({ expiresAt, ...job }) => {
      return 'percentage' in job ? { ...job, percentage: Private.roundPercentage(job.percentage) } : job;
    });
    return { ...r, value: jobs };
  },

  /**
   * get all count
   * filter: { filter? }
   * options: { readPreference? } the options of the read (DbOpsUtils)
   * returns { status, value } or { status, error }
   */
  getAllCount: async (filter, _ctx, options) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    return await DbOpsUtils.getAllCount(config, filter, _ctx, options);
  },

  /**
   * get one: a job with its inner jobs; a job without activity is cancelled first
   * projection: the fields of the job, all by default; the inner jobs are read only when they are asked, so a page that
   *   follows a job reads one object ({ id: 1, state: 1, percentage: 1 })
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    const config = await Private.getConfig(_ctx);
    let options = null;
    let r = await DbOpsUtils.getOne(config, objID, Private.JobProjection, _ctx, options);
    if (r.error) {
      return r;
    }

    // without activity: cancelled, then read again on the primary (also when its caller went on meanwhile)
    if (Private.isInactive(r.value)) {
      const rCancel = await Private.cancelInactive(objID, _ctx);
      if (rCancel.error) {
        return rCancel;
      }
      options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
      r = await DbOpsUtils.getOne(config, objID, Private.JobProjection, _ctx, options);
      if (r.error) {
        return r;
      }
    }

    // the inner jobs: asked, or no field is asked by its name ({ _id: 0 })
    const asksFields = Object.values(projection || {}).some((value) => value);
    let innerJobs = [];
    if (!asksFields || projection.innerJobs) {
      const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
      const filter = { filter: { jobID: objID }, projection: { _id: 0 } };
      const rInnerJobs = await DbOpsUtils.getAll(innerJobsConfig, filter, _ctx, options);
      if (rInnerJobs.error) {
        return rInnerJobs;
      }
      innerJobs = rInnerJobs.value;
    }

    // success
    const job = Private.getJobWithInnerJobs(r.value, innerJobs);
    const value = asksFields ? CommonUtils.getProjectedObj(job, projection) : job;
    return { status: 200, value };
  },

  /**
   * post: a job with all its inner jobs, none started (an inner job is not added later: the percentage would go back)
   * objInfo: { name, innerJobs: [{ name, quota?, innerJobs?: [{ name, quota? }] }] }
   * example: { name: 'resync', innerJobs: [{ name: 'students', quota: 40 }, { name: 'groups', quota: 60, innerJobs: [
   *   { name: 'names' }, { name: 'members' }] }] }
   * returns { status, value: the job with its inner jobs } or { status, error }
   */
  post: async (objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted, no unknown keys

    const jobID = CommonUtils.uuidc();
    const expiresAt = new Date(Date.now() + JobsConstants.ExpiresIn * 1000); // a date, for the TTL index

    // the inner jobs first: a job that is seen always has them
    const innerJobsConfig = await Private.getInnerJobsConfig(_ctx);
    const innerJobs = Private.getInnerJobsToPost(jobID, { id: jobID, jobQuota: 100 }, objInfo.innerJobs, expiresAt);
    const rInnerJobs = await DbOpsUtils.postAll(innerJobsConfig, innerJobs, _ctx);

    // the job
    const config = await Private.getConfig(_ctx);
    const jobInfo = {
      id: jobID,
      type: JobsConstants.Type,
      name: objInfo.name,
      state: State.NotStarted,
      percentage: 0,
      expiresAt,
    };
    const r = rInnerJobs.error ? rInnerJobs : await DbOpsUtils.post(config, jobInfo, _ctx);

    // failed: the inner jobs without a job are removed
    if (r.error) {
      const rDelete = await DbOpsUtils.deleteAll(innerJobsConfig, { filter: { jobID } }, _ctx);
      if (rDelete.error) {
        console.log(
          `\n${JobsConstants.ServiceName}: failed to remove the inner jobs of ${jobID}: ${rDelete.error.message}`
        );
      }
      return r;
    }

    // success
    const job = Private.getJobWithInnerJobs(r.value, innerJobs);
    return { status: 201, value: job };
  },

  /**
   * put the progress of an inner job that has no inner jobs; its parents follow
   * objInfo: { state?, percentage? } without a state it is in progress; a success is 100 percent
   * example: names { percentage: 60 } -> names 60, groups 30, resync 18, all in progress
   * a percentage or a state that is not further than the one it has changes nothing, but it is an activity of the job:
   *   names { percentage: 50 } -> names is still 60; its caller can send the same progress while a long step runs
   * returns { status, value: { id, jobID, state, percentage } the inner job as it is now } or { status, error }: 409
   *   when it has ended (the job was cancelled), so its caller can stop
   */
  putProgress: async (objID, objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.PutProgress.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted, no unknown keys

    // a success is all of it; an inner job with a percentage is not only started
    let state = objInfo.state || State.InProgress;
    let percentage = objInfo.percentage || 0;
    if (state === State.Success) {
      percentage = 100;
    }
    if (state === State.Started && percentage > 0) {
      state = State.InProgress;
    }

    // the inner job; one that ended with the same state is the same update again: its parents may have missed it
    let r = await Private.writeProgress(objID, state, percentage, _ctx);
    if (r.status === 409) {
      r = await Private.getRefusedProgress(objID, state, _ctx);
      if (r.error) {
        return r;
      }
    } else if (r.error) {
      return r;
    } else {
      // its parents: what it gained
      const gained = Math.max(percentage - r.value.percentage, 0);
      const rParents = await Private.addProgressToParents(r.value, gained, _ctx);
      if (rParents.error) {
        return rParents;
      }
    }

    // it ended: its parents may end too
    const isEnded = !NotEndedStates.includes(state);
    if (isEnded) {
      const rEnd = await Private.endParents(r.value, _ctx);
      if (rEnd.error) {
        return rEnd;
      }
    }

    // success: the inner job as it is now (one that was in progress already stays so, also when it is started again)
    const isInProgress = state === State.Started && r.value.state === State.InProgress;
    const newPercentage = Math.max(percentage, r.value.percentage);
    const value = {
      id: objID,
      jobID: r.value.jobID,
      state: isInProgress ? State.InProgress : state,
      percentage: Private.roundPercentage(newPercentage),
    };
    return { status: 200, value };
  },

  /**
   * put the state of a job: end it before its inner jobs end (its caller gives up, or somebody cancels it); everything
   * in it that did not end is ended too
   * objInfo: { state } cancelled or failed
   * returns { status, value: { id, state } } or { status, error }: the state is failed when one of its inner jobs
   *   failed before, also when it is cancelled; 409 when the job has ended with another state
   */
  putState: async (objID, objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.PutState.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted, no unknown keys

    // the job as it is now
    const config = await Private.getConfig(_ctx);
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rJob = await DbOpsUtils.getOne(config, objID, { _id: 0, id: 1, state: 1 }, _ctx, primary);
    if (rJob.error) {
      return rJob;
    }

    // it has ended: the same state is the same update again
    const job = rJob.value;
    if (!Private.isNotEnded(job)) {
      return job.state === objInfo.state
        ? { status: 200, value: job }
        : Private.error(409, `The job ${objID} has ended: ${job.state}`);
    }

    // end it
    const r = await Private.endJob(objID, objInfo.state, _ctx);
    if (r.error) {
      return r;
    }
    return { status: 200, value: { id: objID, state: r.value } };
  },

  /**
   * notification
   * notification: { serviceName, added: [ { id, ... } ], removed, modified  }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // a school that was deleted: its jobs are removed (the jobs reference no objects of other services)
    if (notification.serviceName === SchoolsRest.Constants.ServiceName) {
      return await Private.onSchoolsNotification(notification, _ctx);
    }

    console.log(
      `\n${JobsConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
    );
    return { status: 200, value: false };
  },
};

module.exports = {
  ...Public,
  Validators,
  Constants: JobsConstants,
};
