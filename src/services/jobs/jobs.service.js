/**
 * Jobs service
 *
 * a job follows a work done by another service (its caller): the caller creates the job, does the work and updates the
 * job; the jobs service does no work itself. How a caller uses it, and how it stops when its job is cancelled: jobs.rest.js
 *
 * the layers: a job, its inner jobs (at least one), and the inner jobs of an inner job (optional). The jobs are in one
 * collection, the inner jobs of both levels in another one. The examples are about this job:
 *   resync
 *     students (parentQuota 40)
 *     groups   (parentQuota 60)
 *       names    (parentQuota 50: half of the groups, so 30 of the job)
 *       members  (parentQuota 50: half of the groups, so 30 of the job)
 *
 * - the progress is given only to the inner jobs that have no inner jobs (students, names, members); the percentage and
 *   the state of the others (groups, resync) come from them (jobs.inner.service.js)
 * - the percentage and the state never go back; an update that would take them back changes nothing (200), but it counts
 *   as an activity of the job (its modifiedCount and its lastModifiedTimestamp)
 * - an update of a job that was cancelled answers 410, and only then: its caller stops its work
 * - a job without activity for InactivityTimeout is cancelled, when somebody looks at it: a job is in the collection of
 *   its school, so a timer would ask the collection of every school each minute, for almost never a job
 *
 * the files: jobs.service.js (the calls of the service, the jobs), jobs.inner.service.js (the inner jobs, and how their
 * parents follow them), jobs.utils.js (the rules, without the database)
 */

const Joi = require('joi');

const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const EventsRest = require('../rest/events.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const JobsConstants = require('./jobs.constants.js');
const JobsDatabase = require('./jobs.database.js');
const JobsInnerService = require('./jobs.inner.service.js');
const JobsUtils = require('./jobs.utils.js');

const { State, NotEndedStates } = JobsConstants;

/**
 * validation
 */
const Utils = {
  /**
   * the parentQuota of the inner jobs of the same parent: every one has it (100 in all), or none has it (they share the
   * parent equally)
   * example: [40, 60] or [] -> accepted; [40] or [40, 40] -> refused
   */
  checkQuotas: (innerJobs, helpers) => {
    const quotas = innerJobs.map((innerJob) => innerJob.parentQuota).filter((quota) => quota !== undefined);
    if (!quotas.length) {
      return innerJobs;
    }

    const total = quotas.reduce((sum, quota) => sum + quota, 0);
    if (quotas.length !== innerJobs.length || Math.round(total) !== 100) {
      return helpers.message('{{#label}} must have the parentQuota of every inner job, 100 in all, or of none');
    }
    return innerJobs;
  },

  /**
   * the params are the values of the title or of the message given with them (the texts are translated when they are
   * set)
   * example: { messageID: 'jobs.resync.names', params: { done: 5 } } -> accepted; { params: { done: 5 } } -> refused
   */
  checkParams: (objInfo, helpers) => {
    const hasText = objInfo.titleID !== undefined || objInfo.messageID !== undefined;
    if (objInfo.params && !hasText) {
      return helpers.message('"params" must come with their "titleID" or "messageID"');
    }
    return objInfo;
  },

  /**
   * the schema of the inner jobs of a parent (at least one)
   * innerJob: the schema of one of them
   */
  getInnerJobsSchema: (innerJob) => {
    return Joi.array().items(innerJob).min(1).max(JobsConstants.MaxInnerJobs).custom(Utils.checkQuotas);
  },
};

const Schema = {
  // what people read: the ids of two texts of src/translations (or the texts themselves), and the values in them, like
  // the messageID and the args of an event
  Texts: Joi.object().keys({
    titleID: Joi.string().trim().min(1).max(128), // what the job is
    messageID: Joi.string().trim().allow('').max(1024), // what it does now ('': nothing to say anymore)
    params: Joi.object()
      .pattern(/^[a-z][\w-]{0,63}$/i, [Joi.string().allow('').max(1024), Joi.number(), Joi.boolean()])
      .max(32),
  }),

  ParentQuota: Joi.number().greater(0).max(100), // the part of its parent that an inner job is, in percents
};

// an inner job, without its own inner jobs
Schema.InnerJob = Schema.Texts.fork(['titleID'], (x) => x.required() /*make required */).keys({
  parentQuota: Schema.ParentQuota,
});

// a change of a job or of an inner job: any of its fields
Schema.Change = Schema.Texts.keys({
  state: Joi.string().valid(State.Started, State.InProgress, State.Success, State.Cancelled, State.Failed),
  percentage: Joi.number().min(0).max(100),
})
  .min(1) // a change has at least one field
  .custom(Utils.checkParams);

// a change made by an admin: the job is cancelled
Schema.Cancel = Joi.object().keys({ state: Joi.string().valid(State.Cancelled).required() });

const Validators = {
  Get: {
    filter: ['id', 'jobType', 'title', 'message', 'state', 'createdTimestamp'],
    sort: { createdTimestamp: -1 },
  },

  // a job has at least one inner job; an inner job of the second level has none
  Post: Schema.Texts.fork(['titleID'], (x) => x.required() /*make required */).keys({
    jobType: Joi.string().trim().min(1).max(64).required(), // the kind of work, for its display in the UI
    innerJobs: Utils.getInnerJobsSchema(
      Schema.InnerJob.keys({ innerJobs: Utils.getInnerJobsSchema(Schema.InnerJob) })
    ).required(),
  }),

  Put: Schema.Change,
  Patch: Joi.object().keys({ set: Schema.Change.required() }), // for patch the allowed operation is set

  PutState: Schema.Cancel,
  PatchState: Joi.object().keys({ set: Schema.Cancel.required() }),
};

const Private = {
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
   * change a job or an inner job, by its id
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }, already validated
   */
  putAny: async (objID, objInfo, _ctx) => {
    // an inner job: most of the changes, so it is tried first (one call)
    const r = await JobsInnerService.put(objID, objInfo, _ctx);
    if (r.status !== 404) {
      return r;
    }
    return await Private.putJob(objID, objInfo, _ctx);
  },

  /**
   * change a job: its texts, or its end before the one of its inner jobs (cancelled, failed)
   * returns { status, value: { id, jobID, state, percentage } the job as it is now } or { status, error }: the state is
   *   failed when one of its inner jobs failed before, also when it is cancelled; 410 when the job was cancelled, 409
   *   when it has ended otherwise
   */
  putJob: async (objID, objInfo, _ctx) => {
    const { state, percentage, ...texts } = objInfo;
    const { jobs } = await JobsDatabase.getConfigs(_ctx);
    const projection = { _id: 0, id: 1, state: 1, percentage: 1 };

    // the job as it is now
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rJob = await DbOpsUtils.getOne(jobs, objID, projection, _ctx, primary);
    if (rJob.error) {
      return rJob;
    }
    const value = { ...JobsUtils.getProjectedJob(rJob.value), jobID: objID };

    // its progress comes from its inner jobs
    const isEnd = state === State.Cancelled || state === State.Failed;
    if (percentage !== undefined || (state && !isEnd)) {
      return Private.error(400, `The progress of the job ${objID} comes from its inner jobs`);
    }

    // it has ended: 200 for the same end again, otherwise refused
    if (JobsUtils.isEnded(value.state)) {
      const status = JobsUtils.getEndedStatus(value.state, state);
      return status === 200 ? { status, value } : Private.error(status, `The job ${objID} has ended: ${value.state}`);
    }

    // its texts (without them: an activity of the job)
    JobsUtils.translate(texts, _ctx);
    const options = { filter: { state: { $in: NotEndedStates } } };
    const r = await DbOpsUtils.put(jobs, objID, texts, projection, _ctx, options);
    if (r.status === 409) {
      return await Private.putJob(objID, objInfo, _ctx); // it has ended meanwhile: the same change again answers how
    }
    if (r.error) {
      return r;
    }
    if (!isEnd) {
      return { status: 200, value };
    }

    // its end
    const rEnd = await JobsInnerService.endJob(objID, state, _ctx);
    if (rEnd.error) {
      return rEnd;
    }
    const ended = JobsUtils.getProjectedJob({ ...value, ...rEnd.value });
    return { status: 200, value: { ...ended, jobID: objID } };
  },

  /**
   * the filter of the jobs that did not end and have no activity for too long
   */
  getInactiveFilter: () => {
    const inactiveSince = new Date(Date.now() - JobsConstants.InactivityTimeout).toISOString();
    return { state: { $in: NotEndedStates }, lastModifiedTimestamp: { $lt: inactiveSince } };
  },

  /**
   * cancel a job when it has no activity for too long
   * the job is checked by a change (another pod may have found it too, or its caller may go on), which is its last
   * activity: if this process stops before the job is cancelled, it is found again after the next timeout
   * returns { status, value: true when it was cancelled } or { status, error }
   */
  cancelInactive: async (jobs, jobID, _ctx) => {
    const filter = Private.getInactiveFilter();
    const r = await DbOpsUtils.put(jobs, jobID, {}, { _id: 0, id: 1 }, _ctx, { filter });
    if (r.error) {
      return r.status === 409 ? { status: 200, value: false } : r;
    }

    console.log(`\n${JobsConstants.ServiceName}: ${jobID} has no activity for too long, it is cancelled`);
    const rEnd = await JobsInnerService.endJob(jobID, State.Cancelled, _ctx);
    return rEnd.error ? rEnd : { status: 200, value: true };
  },

  /**
   * cancel the jobs of the school without activity, before they are listed; a failure is logged and the list is still
   * given
   * returns true when a job was cancelled
   */
  cancelAllInactive: async (jobs, _ctx) => {
    const filter = { filter: Private.getInactiveFilter(), projection: { _id: 0, id: 1 } };
    const rJobs = await DbOpsUtils.getAll(jobs, filter, _ctx);
    if (rJobs.error) {
      console.log(`\n${JobsConstants.ServiceName}: failed to get the inactive jobs: ${rJobs.error.message}`);
      return false;
    }

    let cancelled = false;
    for (const { id } of rJobs.value) {
      const r = await Private.cancelInactive(jobs, id, _ctx);
      if (r.error) {
        console.log(`\n${JobsConstants.ServiceName}: failed to cancel the inactive job ${id}: ${r.error.message}`);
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
    const { jobs } = await JobsDatabase.getConfigs(_ctx);

    // the jobs that were just cancelled are read on the primary
    const cancelled = await Private.cancelAllInactive(jobs, _ctx);
    const readOptions = cancelled ? { ...options, readPreference: DbOpsUtils.Constants.ReadPrimary } : options;

    const r = await DbOpsUtils.getAll(jobs, filter, _ctx, readOptions);
    if (r.error) {
      return r;
    }
    return { ...r, value: r.value.map(JobsUtils.getProjectedJob) };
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

    const { jobs } = await JobsDatabase.getConfigs(_ctx);
    return await DbOpsUtils.getAllCount(jobs, filter, _ctx, options);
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
    const { jobs } = await JobsDatabase.getConfigs(_ctx);

    // the job
    let options = null;
    let r = await DbOpsUtils.getOne(jobs, objID, { _id: 0 }, _ctx, options);
    if (r.error) {
      return r;
    }

    // without activity: cancelled, then read again on the primary (also when its caller went on meanwhile)
    const inactive = Private.getInactiveFilter();
    const isOld = r.value.lastModifiedTimestamp < inactive.lastModifiedTimestamp.$lt;
    if (isOld && !JobsUtils.isEnded(r.value.state)) {
      const rCancel = await Private.cancelInactive(jobs, objID, _ctx);
      if (rCancel.error) {
        return rCancel;
      }
      options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
      r = await DbOpsUtils.getOne(jobs, objID, { _id: 0 }, _ctx, options);
      if (r.error) {
        return r;
      }
    }

    // its inner jobs: asked, or no field is asked by its name ({ _id: 0 })
    const asksFields = Object.values(projection || {}).some((value) => value);
    let innerJobs = [];
    if (!asksFields || projection.innerJobs) {
      const rInnerJobs = await JobsInnerService.getAll(objID, _ctx, options);
      if (rInnerJobs.error) {
        return rInnerJobs;
      }
      innerJobs = rInnerJobs.value;
    }

    // success
    const job = JobsUtils.getProjectedJobWithInnerJobs(r.value, innerJobs);
    const value = asksFields ? CommonUtils.getProjectedObj(job, projection) : job;
    return { status: 200, value };
  },

  /**
   * post: a job with all its inner jobs, none started (an inner job is not added later: the percentage would go back)
   * objInfo: { jobType, titleID, messageID?, params?, innerJobs: [inner job] }
   *   inner job: { titleID, messageID?, params?, parentQuota?, innerJobs? } parentQuota: the part of its parent that it is,
   *   in percents
   * example: { jobType: 'resync', titleID: 'jobs.resync', innerJobs: [
   *   { titleID: 'jobs.resync.students', parentQuota: 40 },
   *   { titleID: 'jobs.resync.groups', parentQuota: 60, innerJobs: [
   *     { titleID: 'jobs.resync.names' }, { titleID: 'jobs.resync.members' }] }] }
   * the job has also the user who created it, from the request: { id, username }, or the system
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
    const { innerJobs, ...jobInfo } = v.value; // the validated value: converted, no unknown keys

    // the job and its inner jobs, of both levels
    const jobID = CommonUtils.uuidc();
    const job = {
      ...jobInfo,
      id: jobID,
      type: JobsConstants.Type,
      user: JobsUtils.getUser(_ctx), // who created it: { id, username }
      state: State.NotStarted,
      percentage: 0,
    };
    const innerJobsToPost = JobsUtils.getInnerJobsToPost(jobID, jobID, innerJobs);

    // their translations, and when the database removes them (a date, for the TTL index)
    const expiresAt = new Date(Date.now() + JobsConstants.ExpiresIn * 1000);
    const [newJob, ...newInnerJobs] = [job, ...innerJobsToPost].map((item) => {
      const translated = JobsUtils.translate(item, _ctx);
      return { ...CommonUtils.patch2obj(translated), expiresAt };
    });

    // the inner jobs first: a job that is seen always has them
    const configs = await JobsDatabase.getConfigs(_ctx);
    const rInnerJobs = await DbOpsUtils.postAll(configs.innerJobs, newInnerJobs, _ctx);
    const r = rInnerJobs.error ? rInnerJobs : await DbOpsUtils.post(configs.jobs, newJob, _ctx);

    // failed: the inner jobs without a job are removed
    if (r.error) {
      const rDelete = await DbOpsUtils.deleteAll(configs.innerJobs, { filter: { jobID } }, _ctx);
      if (rDelete.error) {
        console.log(
          `\n${JobsConstants.ServiceName}: failed to remove the inner jobs of ${jobID}: ${rDelete.error.message}`
        );
      }
      return r;
    }

    // success
    const value = JobsUtils.getProjectedJobWithInnerJobs(newJob, newInnerJobs);
    return { status: 201, value };
  },

  /**
   * put (only the services): a change of a job or of an inner job, by its id, with any of its fields
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
   * - an inner job without inner jobs: all of them; its parents follow it. A percentage without a state is in progress, a
   *   success is 100 percent
   * - an inner job that has inner jobs: only its texts (its progress comes from them)
   * - a job: its texts, and its end before the one of its inner jobs: cancelled or failed
   * example: names { percentage: 60 } -> names 60, groups 30, resync 18, all in progress
   * a percentage or a state that is not further than the one it has changes nothing, but it is an activity of the job:
   *   names { percentage: 50 } -> names is still 60; its caller can send the same progress while a long step runs
   * returns { status, value: { id, jobID, state, percentage } as it is now } or { status, error }: 410 when it was
   *   cancelled (its caller stops its work), 409 when it has ended otherwise
   */
  put: async (objID, objInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Put.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }

    // the validated value: converted, no unknown keys
    return await Private.putAny(objID, v.value, _ctx);
  },

  /**
   * patch (only the services): the same change as put
   * patchInfo: { set: { state?, percentage?, titleID?, messageID?, params? } }
   */
  patch: async (objID, patchInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return Private.errorNoTenant(_ctx);
    }

    // validate
    const v = Validators.Patch.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }

    // the validated value: converted, no unknown keys
    return await Private.putAny(objID, v.value.set, _ctx);
  },

  /**
   * put state: an admin of the school (a portal admin in the Portal School) cancels a job; everything in it that did not end is cancelled too, and its caller
   * gets 410 for its next update, so it stops its work
   * objInfo: { state } cancelled
   * returns { status, value: { id, jobID, state, percentage } } or { status, error }: the state is failed when one of
   *   its inner jobs failed before; 409 when the job has ended with another state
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

    // the job before: its title is the target of the event
    const { jobs } = await JobsDatabase.getConfigs(_ctx);
    const projection = { _id: 0, id: 1, type: 1, state: 1, '_lang_en.title': 1 };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rJob = await DbOpsUtils.getOne(jobs, objID, projection, _ctx, primary);
    if (rJob.error) {
      return rJob;
    }
    const job = rJob.value;

    // cancel it
    const r = await Private.putJob(objID, objInfo, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for cancel (not when it was cancelled already)
    if (!JobsUtils.isEnded(job.state)) {
      const target = { id: job.id, type: job.type, name: job._lang_en.title.slice(0, 128) };
      await EventsRest.raiseEventForObject(JobsConstants.ServiceName, 'cancel', target, objInfo, _ctx);
    }
    return r;
  },

  /**
   * patch state: an admin of the school cancels a job, the same change as put state
   * patchInfo: { set: { state } }
   */
  patchState: async (objID, patchInfo, _ctx) => {
    // validate
    const v = Validators.PatchState.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }
    return await Public.putState(objID, v.value.set, _ctx);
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
