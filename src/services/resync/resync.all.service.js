/**
 * Resync all service: updates all the references of a school, so also the ones whose failed notification was not saved
 *
 * a resync is saved first (post), with an entry for each target service:
 *   { id: 'R1', targetServiceName: 'users', job: { id: 'J2', jobID: 'J1', tenantID: 'portal' }, isRegular: false }
 *   { id: 'R2', targetServiceName: 'students', job: { id: 'J3', jobID: 'J1', tenantID: 'portal' }, isRegular: false }
 * - job: the inner job of the service, in the job of the resync, and the school where the job is
 * - isRegular: true for the one of every 7 days, false when a portal admin asked for it
 * - startedAt: when the target service was called (null: not yet)
 * they are in the collection of the school, together with its failed notifications (ResyncNotificationsService)
 *
 * then the target services are done one after the other (ResyncService.resyncSchool); for the students
 * (resyncTargetService):
 * 1. lock the students service of the school, so its notifications wait; the other target services are still notified
 * 2. read its entry: R2
 * 3. call it without ids, no notification is read: the students service reads all the groups from the groups service,
 *    some at a time, with the ids of their students, and updates the students whose groups are different (the same for
 *    its classes, ...); the end of the work is in the job J3
 * 4. clear R2, and the notifications of the students service that were saved before the call: they are done with it
 * 5. unlock it; the notifications that were saved meanwhile are sent now
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const JobsRest = require('../rest/jobs.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncJobsService = require('./resync.jobs.service.js');
const ResyncLocksService = require('./resync.locks.service.js');
const ResyncSchoolsService = require('./resync.schools.service.js');
const ResyncTargetsService = require('./resync.targets.service.js');

const Private = {
  /**
   * config
   * returns { serviceName, collection, maxTimeMS }
   */
  getConfig: async (_ctx) => {
    return {
      serviceName: ResyncConstants.ServiceName,
      collection: await ResyncDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
  },

  /**
   * read the saved entries of the resyncs, in the order they were saved
   * filter: which ones, limit: at most this many (0: all)
   * returns { status, value: [{ id, targetServiceName, job, isRegular, startedAt }] } or { status, error }
   */
  getAll: async (config, filter, limit, _ctx) => {
    const entriesFilter = {
      filter: {
        referenceServiceName: null, // the failed notifications have one
        targetServiceName: { $in: ResyncTargetsService.getServicesNames() }, // a service can be renamed or removed
        ...filter,
      },
      projection: { _id: 0, id: 1, targetServiceName: 1, job: 1, isRegular: 1, startedAt: 1 },
      sort: { _id: 1 },
      limit,
    };
    return await DbOpsUtils.getAll(config, entriesFilter, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
  },

  /**
   * get the next saved entry, as the database is now: it can be cancelled, saved, or done by another process meanwhile
   * the ones with a job are first: they also do the ones that have failed the last time, for the same service
   * filter: { targetServiceName } of which target services
   * returns { status, value: entry, or null when there is none } or { status, error }
   */
  getNext: async (config, filter, _ctx) => {
    const r = await Private.getAll(config, filter, 0, _ctx);
    if (r.error) {
      return r;
    }

    const [firstEntry = null] = r.value;
    const firstEntryWithJob = r.value.find(({ job }) => job);
    return { status: 200, value: firstEntryWithJob || firstEntry };
  },

  /**
   * the inner job of an entry, as ResyncJobsService has it
   * example: { targetServiceName: 'users', job: { id: 'J2', jobID: 'J1', tenantID: 'portal' } }
   *   returns { id: 'J2', jobID: 'J1', targetServiceName: 'users', _ctx: { tenantID: 'portal', ... } }
   */
  getInnerJob: (entry, _ctx) => {
    const { id, jobID, tenantID } = entry.job;
    return { id, jobID, targetServiceName: entry.targetServiceName, _ctx: { ..._ctx, tenantID } };
  },

  /**
   * call the target service of an entry without ids, and wait for the end of its work
   * returns { status, value: count of the changed objects } or { status, error }
   */
  callTargetService: async (lockedTargetService, entry, _ctx) => {
    let innerJob = null;

    if (entry.job) {
      innerJob = Private.getInnerJob(entry, _ctx);
    } else {
      // it failed the last time, and its job has ended then: a new one, that the admins do not see
      const rJob = await ResyncJobsService.postInternal(entry.targetServiceName, _ctx);
      if (rJob.error) {
        return rJob;
      }
      innerJob = rJob.value;
    }

    return await ResyncTargetsService.resyncTargetService(lockedTargetService, innerJob, {}, _ctx);
  },

  /**
   * save when the work of an entry starts, before its target service is called
   * a process that stops in the middle does not stop the target service: another process goes on later with the same
   * job, and this work still has the objects as they were at its first start
   * returns { status, value: startedAt } or { status, error }
   */
  putStartedAt: async (config, entry, _ctx) => {
    if (entry.startedAt) {
      return { status: 200, value: entry.startedAt };
    }

    const startedAt = new Date().toISOString();
    const r = await DbOpsUtils.put(config, entry.id, { startedAt }, { _id: 0, id: 1 }, _ctx);
    return r.error ? r : { status: 200, value: startedAt };
  },

  /**
   * clear the old entries, after the target service has updated all its references: the entry that is done, and what
   * was saved for the same target service before the work has started
   * startedAt: when the work has started; what was saved after it stays, it can be about newer changes
   * example: the students service is done
   *   deleted: its entry, the changed class math that it was not notified of, its regular resync that had failed
   * returns { status, value: deleted count } or { status, error }
   */
  deleteOldEntries: async (config, entry, startedAt, _ctx) => {
    const savedBefore = {
      job: null, // an entry with a job is done by itself: somebody can look at its job
      referenceServiceName: { $ne: SchoolsRest.Constants.ServiceName }, // they are for the users of every school
      createdTimestamp: { $lt: startedAt },
    };
    const filter = { targetServiceName: entry.targetServiceName, $or: [{ id: entry.id }, savedBefore] };
    return await DbOpsUtils.deleteAll(config, { filter }, _ctx);
  },

  /**
   * change what is saved for an entry whose work has failed
   * failedStatus: why; 410: its job was cancelled
   * returns { status, value: true when it is done again later, false when it was deleted } or { status, error }
   */
  putFailed: async (config, entry, failedStatus, _ctx) => {
    const { id, job, isRegular } = entry;

    // 1. an admin has cancelled the job: the other services of this job are not called either
    if (job && failedStatus === 410) {
      const rCancelled = await DbOpsUtils.deleteAll(config, { filter: { 'job.jobID': job.jobID } }, _ctx);
      return rCancelled.error ? rCancelled : { status: 200, value: false };
    }

    // 2. an admin asked for it: the failure is in the job
    if (!isRegular) {
      const rDelete = await DbOpsUtils.deleteAll(config, { filter: { id } }, _ctx);
      return rDelete.error ? rDelete : { status: 200, value: false };
    }

    // 3. a regular one stays saved; its job has ended, so the next time it gets a new one
    const rPut = await DbOpsUtils.put(config, id, { job: null, startedAt: null }, { _id: 0, id: 1 }, _ctx);
    return rPut.error ? rPut : { status: 200, value: true };
  },

  /**
   * do the next saved entry of a target service
   * lockedTargetService: the target service, locked by this work (ResyncLocksService.lockForResync)
   * returns as resyncTargetService
   */
  resyncNext: async (lockedTargetService, targetServiceName, _ctx) => {
    const config = await Private.getConfig(_ctx);

    // 1. its entry
    const rEntry = await Private.getNext(config, { targetServiceName }, _ctx);
    if (rEntry.error) {
      return rEntry;
    }

    const entry = rEntry.value;
    if (!entry) {
      return { status: 200, value: false }; // another process has just done it
    }

    const rStart = await Private.putStartedAt(config, entry, _ctx);
    if (rStart.error) {
      return rStart;
    }

    // 2. call the target service
    const r = await Private.callTargetService(lockedTargetService, entry, _ctx);

    // 3. keep it locked; another process has it now: it goes on with the same job
    const rLock = await ResyncLocksService.extendLock(lockedTargetService, _ctx);
    if (rLock.error) {
      return rLock;
    }

    // 4. done: clear the old entries; if the process stops before this, the service is only called once more
    if (!r.error) {
      const rDelete = await Private.deleteOldEntries(config, entry, rStart.value, _ctx);
      return rDelete.error ? rDelete : { status: 200, value: true };
    }

    // 5. failed
    console.log(
      `\n${ResyncConstants.ServiceName}: the resync of the ${targetServiceName} failed: ${r.status} ${r.error.message}`
    );
    const rFailed = await Private.putFailed(config, entry, r.status, _ctx);
    if (rFailed.error) {
      return rFailed;
    }

    // always 500, also when the target service answered 409 or 404: these are only for the lock
    const isDoneAgain = rFailed.value;
    return isDoneAgain ? { status: 500, error: r.error } : { status: 200, value: false };
  },
};

const Public = {
  /**
   * post: save the resync of all the references of a school (the tenant of _ctx)
   * innerJobs: [innerJob] one for each target service, in their order (ResyncJobsService.post)
   * options: { isRegular } true: the services that fail are called again until they succeed
   *   false: an admin asked for it, they see the failure in the job, and it is not done again
   * returns { status, value: count } or { status, error }
   */
  post: async (innerJobs, options, _ctx) => {
    // 1. save an entry for each service; the database removes the ones that are still there after ExpiresIn
    const config = await Private.getConfig(_ctx);
    const expiresAt = new Date(Date.now() + ResyncConstants.ExpiresIn * 1000);
    const entries = innerJobs.map(({ id, jobID, targetServiceName, _ctx: jobCtx }) => {
      return {
        targetServiceName,
        job: { id, jobID, tenantID: jobCtx.tenantID },
        isRegular: options.isRegular,
        startedAt: null,
        expiresAt,
      };
    });
    const r = await DbOpsUtils.postAll(config, entries, _ctx);
    if (r.error) {
      return r;
    }

    // 2. the school waits for it now; after it was saved (see ResyncSchoolsService.endSchoolResync)
    const rSet = await ResyncSchoolsService.setSchoolWaitsForResync(_ctx.tenantID, _ctx);
    return rSet.error ? rSet : { status: 201, value: r.value.length };
  },

  /**
   * if a resync of all the references of a school (the tenant of _ctx) waits, or is in progress; the services that are
   * only called again after a failure do not count
   * returns { status, value: true or false } or { status, error }
   */
  isInProgress: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await Private.getAll(config, { job: { $ne: null } }, 1, _ctx);
    return r.error ? r : { status: 200, value: r.value.length > 0 };
  },

  /**
   * get the next target service of a school (the tenant of _ctx) that has a saved entry, in their order
   * failedServicesNames: the ones that are not taken again now
   * returns { status, value: 'students', or null when there is none } or { status, error }
   */
  getNextTargetServiceName: async (failedServicesNames, _ctx) => {
    const config = await Private.getConfig(_ctx);

    const servicesNames = ResyncTargetsService.getServicesNames(); // a service can be renamed or removed
    const nextServicesNames = servicesNames.filter((name) => !failedServicesNames.includes(name));

    const rEntry = await Private.getNext(config, { targetServiceName: { $in: nextServicesNames } }, _ctx);
    return rEntry.error ? rEntry : { status: 200, value: rEntry.value?.targetServiceName || null };
  },

  /**
   * update all the references of a target service of a school (the tenant of _ctx), for its next saved entry; the queue
   * of the target service calls it (ResyncQueueService)
   * returns { status, value } or { status, error }
   *   value: true when it is done; false when it is not, and it is not done again: an admin sees the failure in the
   *     job, its job was cancelled, or another process has just done it
   *   409: another process does it now, 404: the school was deleted
   *   500: it has failed, and it is done again later
   */
  resyncTargetService: async (targetServiceName, _ctx) => {
    // 1. lock it: only one work calls it at a time; its notifications that are sent now end before
    const rLock = await ResyncLocksService.lockForResync(targetServiceName, _ctx);
    if (rLock.error) {
      return rLock;
    }
    const lockedTargetService = rLock.value;

    // 2. do it
    const r = await Private.resyncNext(lockedTargetService, targetServiceName, _ctx);

    // 3. unlock it; its saved notifications are still to be sent, when this did not do them
    const isDone = r.value === true;
    await ResyncLocksService.unlock(lockedTargetService, isDone, _ctx);

    return r;
  },

  /**
   * end the jobs of the saved resyncs of a school that was deleted (the tenant of _ctx), before they are deleted: the
   * job of all the schools is in the Portal School, and it ends only when all its inner jobs ended
   * returns { status, value: count } or { status, error }
   */
  endAllJobs: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await Private.getAll(config, { job: { $ne: null } }, 0, _ctx);
    if (r.error) {
      return r;
    }

    const innerJobs = r.value.map((entry) => Private.getInnerJob(entry, _ctx));
    await ResyncJobsService.endAll(innerJobs, JobsRest.Constants.State.Success);

    return { status: 200, value: innerJobs.length };
  },
};

module.exports = { ...Public };
