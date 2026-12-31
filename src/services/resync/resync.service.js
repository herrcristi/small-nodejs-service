/**
 * Resync service: updates the references between the services when a notification was lost
 *
 * a service keeps some fields of the objects of the other services (a student has the names of its classes), and it is
 * notified when these objects change. When a service does not get a notification, the resync service calls it again
 * later
 *
 * example: the class math was renamed while the students service was stopped
 * 1. the classes service has the change: it notifies the students service, and after the last failed attempt it calls
 *    the resync service: post({ serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] })
 * 2. the resync service saves the id of the class and the service to call (ResyncNotificationsService.post), and puts
 *    the school in its execution queue
 * 3. the queue calls the students service right after it (notifyOneSchool):
 *    resync({ job, referenceServiceName: 'classes', referenceIDs: ['math'] })
 * 4. the students service reads math from the classes service, as it is now, and updates classes[] of its own students
 * 5. the resync service sees the end of this work in its job, and removes the saved notification
 *
 * so the service with the change calls the resync service, the resync service calls the services that reference the
 * change, and each of them updates its own objects: the resync service never writes the objects of another service
 *
 * the execution queue has the works to do, each entry is a work on a school; it does not save anything: what there is to
 * do is saved in the database before, so nothing is lost when the process stops
 * - a received change is put in the queue as soon as it is saved
 * - a timer puts the regular works in the queue, every minute: the saved notifications that are still there (their
 *   service was still stopped, or the process has stopped), and the resync of the schools whose time has come. When
 *   something fails, the next time is in 3 minutes, and it is done again until it succeeds
 * (a resync that an admin asked for starts right away, not by the queue: its school is locked before the answer, and it
 * is not done again)
 *
 * a notification that could not even be saved: all the references of each school are updated every 7 days
 * (resyncAllSchools), or when a portal admin asks for it (resyncOneSchool, startResyncAllSchools), see ResyncAllService
 * 1. when it is done, the notifications that were saved before it are deleted: their references are updated
 * 2. the school is notified right after it (notifyOneSchool), for the notifications that were saved meanwhile
 *
 * a change that very many objects can reference is not notified: a changed school (its users), a changed class, a
 * changed group (its students), or many schedules changed together. The service that has the change gives it to the
 * resync service in the same way (ResyncRest.startResync), and the request that made the change does not wait
 *
 * a resync only updates the references, as their objects are now: it never changes the status of a school or of a user
 * (a pending one is made active only by a login)
 *
 * not done yet:
 * - only the schools of the users, the classes, groups and schedules of the students, the classes and schedules of the
 *   professors, and all the references of the groups and the schedules are updated; for the other references (the users
 *   of the students, professors and admins) the resync function is a placeholder, that ends its job without updating
 *   them
 */
const Joi = require('joi');

const CommonUtils = require('../../core/utils/common.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const EventsRest = require('../rest/events.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const UsersAuthRest = require('../rest/users-auth.rest.js');
const UsersRest = require('../rest/users.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncJobsService = require('./resync.jobs.service.js');
const ResyncNotificationsService = require('./resync.notifications.service.js');
const ResyncAllService = require('./resync.all.service.js');
const ResyncSchoolsService = require('./resync.schools.service.js');
const ResyncTargetsService = require('./resync.targets.service.js');

/**
 * validation
 */
const SchemaID = Joi.string().min(1).max(64);
const Validators = {
  Post: Joi.object().keys({
    serviceName: SchemaID.required(),
    targetServiceName: SchemaID.required(),
    objs: Joi.array()
      .items(
        Joi.object().keys({
          id: SchemaID.required(),
          previousID: SchemaID,
          schoolsIDs: Joi.array().items(SchemaID),
        })
      )
      .min(1)
      .required(),
  }),
};

const Private = {
  Action: {
    Start: 'start', // an admin started the resync of a school
    StartAll: 'startall', // an admin started the resync of all the schools
  },

  /**
   * the timer of the regular works (startTimer)
   */
  Timer: null,

  /**
   * the works of the execution queue
   */
  Work: {
    Notify: 'notify', // the saved notifications of a school (notifyOneSchool)
    Resync: 'resync', // the regular resync of a school (resyncSchoolRegularly)
  },

  /**
   * the execution queue: the entries that wait, the first one is the next, and the count of the ones that are executed
   * an entry: { work, school, promise, resolve } (putInQueue)
   */
  Queue: [],
  RunningQueueEntriesCount: 0,

  /**
   * put a work on a school in the execution queue; it is executed now, or after the ones that wait before it
   * work: one of Private.Work, school: { id, name? }
   * returns a promise of the result of the work: { status, value } or { status, error }; it is never rejected
   */
  putInQueue: (work, school) => {
    // 1. the same entry waits already: it will also do what was just saved
    // example: 50 changes of the school A while the queue is full: one entry for all of them
    const sameEntry = Private.Queue.find((entry) => entry.work === work && entry.school.id === school.id);
    if (sameEntry) {
      return sameEntry.promise;
    }

    // 2. a new one
    const { promise, resolve } = Promise.withResolvers();
    Private.Queue.push({ work, school, promise, resolve });

    // 3. execute it, when there are not too many already
    if (Private.RunningQueueEntriesCount < ResyncConstants.MaxRunningQueueEntries) {
      // who puts the entry can wait for its promise
      /* no await */ Private.executeQueue();
    }

    return promise;
  },

  /**
   * execute the entries of the queue, one after the other, until none waits; it never throws
   * MaxRunningQueueEntries of these loops run at the same time, so a long resync of a school does not stop the other
   * schools; two works on the same school do not run together, the second one does not get its lock
   */
  executeQueue: async () => {
    Private.RunningQueueEntriesCount++;

    while (Private.Queue.length) {
      const { work, school, resolve } = Private.Queue.shift();
      const isResync = work === Private.Work.Resync;
      const r = isResync ? await Private.resyncSchoolRegularly(school) : await Private.notifyOneSchool(school.id);
      resolve(r);
    }

    Private.RunningQueueEntriesCount--;
  },

  /**
   * get the context for the work on a school: no user is logged in
   */
  getCtx: (schoolID) => {
    const user = EventsRest.Constants.NoLoginUsers.Resync;
    return { reqID: 'Resync', lang: 'en', tenantID: schoolID, userID: user, username: user };
  },

  /**
   * get the schools where the failed notification of an object is saved (each school has its own collection)
   * serviceName: the service that has the change, targetServiceName: the service that did not get it
   * obj: { id, schoolsIDs? } the changed object
   * returns [the ids of the schools]
   * example: jane has the student role in the schools A and B, and was renamed; the students service did not get it
   *   serviceName: 'users', targetServiceName: 'students', obj: { id: 'jane', schoolsIDs: ['A', 'B'] }
   *   returns: ['A', 'B']
   */
  getSchoolsIDs: (serviceName, targetServiceName, obj, _ctx) => {
    // a change of a school (it can be deleted, with its collections), or a call of users-auth (a login is of no school)
    const isSchoolsService = serviceName === SchoolsRest.Constants.ServiceName;
    const isUsersAuthService = targetServiceName === UsersAuthRest.Constants.ServiceName;
    if (isSchoolsService || isUsersAuthService) {
      return [SchoolsRest.getPortalSchoolID()];
    }

    // a change of a user: each school where the user has, or had, the role
    if (serviceName === UsersRest.Constants.ServiceName) {
      return obj.schoolsIDs || [];
    }

    // the others: the school of the request
    return [_ctx.tenantID];
  },

  /**
   * notify the target services again, for the saved notifications of a school; it never throws
   * what has failed stays saved, for the next time
   * returns { status, value: true } or { status, error }
   */
  notifyOneSchool: async (schoolID) => {
    const _ctx = Private.getCtx(schoolID);

    try {
      for (;;) {
        // 1. only one process at a time
        // 409: it has no notifications anymore, or another process works on it now, 404: it was deleted
        const rLock = await ResyncSchoolsService.lockSchoolForNotifications(schoolID, _ctx);
        if ([404, 409].includes(rLock.status)) {
          console.log(`\n${ResyncConstants.ServiceName}: ${schoolID} has nothing to notify now: ${rLock.status}`);
          return { status: 200, value: true };
        }
        if (rLock.error) {
          return rLock;
        }
        const lockedSchool = rLock.value;

        // 2. notify
        const r = await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx);
        // then unlock the school
        await ResyncSchoolsService.unlockSchool(lockedSchool, r.error ? { hasNotifications: true } : {}, _ctx);

        const result = r.error ? `failed, done again later: ${r.error.message}` : `${r.value} objects were changed`;
        console.log(`\n${ResyncConstants.ServiceName}: the notifications of ${schoolID}: ${result}`);
        if (r.error) {
          return r;
        }

        // 3. again, for the ones that were saved meanwhile
        // example: the school A is renamed, then the school B while the users of A are updated: B found the lock of A
      }
    } catch (e) {
      // the lock expires after LockTime, then it is done again
      console.log(
        `\n${ResyncConstants.ServiceName}: the notifications of ${schoolID} failed: ${CommonUtils.getLogError(e)}`
      );
      return { status: 500, error: { message: e.message, error: e } };
    }
  },

  /**
   * update all the references of a school that was locked for it, then unlock the school; it never throws
   * lockedSchool: the value of ResyncSchoolsService.lockSchool
   * job: { innerJobs } the value of ResyncJobsService.post, or the job of the school in the one of all the schools
   * options: { isRegular } true: the services that failed are called again the next time
   *   false: an admin asked for it, they see the failure in the job, and it is not done again
   * returns { status, value } or { status, error }
   *   value: true when it is done, false when it stopped: its job was cancelled, or another process has the school now
   */
  resyncLockedSchool: async (lockedSchool, job, options) => {
    const { id: schoolID } = lockedSchool;
    const _ctx = Private.getCtx(schoolID);
    let isStopped = false;
    let failure = null;

    try {
      // 1. the work
      const rResync = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
      const result = rResync.value;
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${schoolID} ended: ${JSON.stringify(result)}`);
      const { startedAt, isCancelled, failedTargetServicesNames } = result;
      const isFailed = !isCancelled && failedTargetServicesNames.length > 0;
      const isDone = !isCancelled && !isFailed;
      isStopped = isCancelled;

      // 2. what changes in the record of the school; nothing when an admin asked for it, and it failed or was cancelled
      let objInfo = {};
      if (isDone || (isCancelled && options.isRegular)) {
        // the next one is in 7 days
        objInfo = { lastResyncTimestamp: startedAt, failedTargetServicesNames: null };
      } else if (isFailed && options.isRegular) {
        // its time does not change, so the services that failed are called again the next time
        objInfo = { failedTargetServicesNames };
      }
      await ResyncSchoolsService.unlockSchool(lockedSchool, objInfo, _ctx);

      if (isFailed) {
        const msg = `The resync of ${schoolID} failed: ${failedTargetServicesNames.join(', ')}`;
        failure = { status: 500, error: { message: msg, error: new Error(msg) } };
      }
    } catch (e) {
      // the lock expires after LockTime
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${schoolID} failed: ${CommonUtils.getLogError(e)}`);
      await ResyncJobsService.endAll(job.innerJobs, JobsRest.Constants.State.Failed);
      return { status: 500, error: { message: e.message, error: e } };
    }

    // 3. the notifications that were saved meanwhile
    const rNotify = await Private.notifyOneSchool(schoolID);
    return failure || (rNotify.error ? rNotify : { status: 200, value: !isStopped });
  },

  /**
   * the regular resync of a school: update all its references, only when its time has come; it never throws
   * school: { id, name }
   * after a failure the next time, only by the services that failed
   * returns { status, value } or { status, error }; value: false when there was nothing to do
   */
  resyncSchoolRegularly: async (school) => {
    const _ctx = Private.getCtx(school.id);

    try {
      // 1. only one process does it; 409: another process has it, or has just done it, 404: it was deleted
      const rLock = await ResyncSchoolsService.lockSchoolForResync(school.id, _ctx);
      if ([404, 409].includes(rLock.status)) {
        console.log(`\n${ResyncConstants.ServiceName}: ${school.id} is not resynced now: ${rLock.status}`);
        return { status: 200, value: false };
      }
      if (rLock.error) {
        return rLock;
      }
      const lockedSchool = rLock.value;

      // 2. all the services, or only the ones that failed the last time: the others do not read all their objects again
      const allTargetServicesNames = ResyncTargetsService.getTargetServicesNames(_ctx);
      const failedTargetServicesNames = allTargetServicesNames.filter((name) => {
        return lockedSchool.failedTargetServicesNames?.includes(name);
      });
      const isRetry = failedTargetServicesNames.length > 0;
      const targetServicesNames = isRetry ? failedTargetServicesNames : allTargetServicesNames;

      // 3. its job, in the school (the admins do not see the ones of the retries); without a job nothing is done now
      const rJob = await ResyncJobsService.post(school, targetServicesNames, _ctx, { isInternal: isRetry });
      if (rJob.error) {
        await ResyncSchoolsService.unlockSchool(lockedSchool, {}, _ctx);
        return rJob;
      }

      // 4. the work
      return await Private.resyncLockedSchool(lockedSchool, rJob.value, { isRegular: true });
    } catch (e) {
      // the lock expires after LockTime
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${school.id} failed: ${CommonUtils.getLogError(e)}`);
      return { status: 500, error: { message: e.message, error: e } };
    }
  },

  /**
   * read a school and lock it, for the resync that an admin asked for
   * returns { status, value: { school, lockedSchool } } or { status, error }: 404 for an unknown school, 409 when
   *   another work on the school is in progress
   */
  lockSchool: async (schoolID, _ctx) => {
    // 1. the school, its name is shown in the job and in the event
    const rSchool = await SchoolsRest.getOne(schoolID, { id: 1, name: 1 }, _ctx);
    if (rSchool.error) {
      return rSchool;
    }

    // 2. only one resync of a school at a time
    let r = await ResyncSchoolsService.lockSchool(schoolID, _ctx);

    // a new school has no record until the next regular work (updateRecords)
    if (r.status === 404) {
      const rPost = await ResyncSchoolsService.postSchoolResync(schoolID, _ctx);
      r = rPost.error ? rPost : await ResyncSchoolsService.lockSchool(schoolID, _ctx);
    }

    if (r.status === 409) {
      const msg = 'The resync of this school is already in progress';
      return { status: 409, error: { message: msg, error: new Error(msg) } };
    }

    return r.error ? r : { status: 200, value: { school: rSchool.value, lockedSchool: r.value } };
  },

  /**
   * update all the references of a school, as a part of the resync of all the schools; it never throws
   * schoolJob: { id, schoolID, innerJobs } the job of the school (ResyncJobsService.postAllSchools)
   * returns { status, value } or { status, error }, see resyncLockedSchool; the job of the school has ended
   */
  resyncSchool: async (schoolJob) => {
    const { schoolID } = schoolJob;
    let rLock = null;

    // 1. lock it
    try {
      rLock = await Private.lockSchool(schoolID, Private.getCtx(schoolID));
    } catch (e) {
      rLock = { status: 500, error: { message: e.message, error: e } };
    }

    if (rLock.error) {
      await ResyncJobsService.endSchoolJob(schoolJob, rLock.status);
      return rLock;
    }

    // 2. the work
    return await Private.resyncLockedSchool(rLock.value.lockedSchool, schoolJob, { isRegular: false });
  },

  /**
   * post the job of a part of the resync of all the schools: a job has at most MaxInnerJobs schools
   * schools: [{ id, name }] all of them, part: which part it is, from 1
   * returns { status, value: { id, schoolsJobs } } or { status, error }, see ResyncJobsService.postAllSchools
   * example: 250 schools
   *   part 1: the schools 1 to 100, part 2: 101 to 200, part 3: 201 to 250
   */
  postAllSchoolsJob: async (schools, part, _ctx) => {
    const { MaxInnerJobs } = JobsRest.Constants;
    const partsCount = Math.ceil(schools.length / MaxInnerJobs);

    const schoolsOfPart = schools.slice((part - 1) * MaxInnerJobs, part * MaxInnerJobs).map(({ id, name }) => {
      return { id, name, targetServicesNames: ResyncTargetsService.getTargetServicesNames(Private.getCtx(id)) };
    });

    return await ResyncJobsService.postAllSchools(schoolsOfPart, part, partsCount, _ctx);
  },

  /**
   * update all the references of all the schools, one school after the other: all of them at once would load the
   * database too much
   * schools: [{ id, name }], firstJob: the job of the first part (postAllSchoolsJob)
   * _ctx: the context of the portal admin who asked for it
   * a school that fails is not done again, its job shows it; the next ones are still done
   * it never throws: nobody waits for it
   */
  doResyncAllSchools: async (schools, firstJob, _ctx) => {
    let job = firstJob;
    let doneCount = 0;
    let failedCount = 0;

    for (let part = 1; ; part++) {
      // 1. the schools of this part
      const { schoolsJobs } = job;
      for (const schoolJob of schoolsJobs) {
        const r = await Private.resyncSchool(schoolJob);

        // the job was cancelled: the next schools are not done
        if (!r.error && !r.value) {
          console.log(`\n${ResyncConstants.ServiceName}: the resync of all the schools stops at ${schoolJob.schoolID}`);
          return;
        }

        // 404: it was deleted meanwhile, there is nothing to do
        if (r.error && r.status !== 404) {
          console.log(
            `\n${ResyncConstants.ServiceName}: ${schoolJob.schoolID} was not resynced: ${r.status} ${r.error.message}`
          );
          failedCount++;
          continue;
        }

        doneCount++;
      }

      // 2. all the schools are done
      if (doneCount + failedCount >= schools.length) {
        break;
      }

      // 3. the job of the next part; only now: a job that waits has no activity, and it would be cancelled
      const rJob = await Private.postAllSchoolsJob(schools, part + 1, _ctx);
      if (rJob.error) {
        console.log(`\n${ResyncConstants.ServiceName}: the resync of all the schools stops: ${rJob.error.message}`);
        return;
      }
      job = rJob.value;
    }

    console.log(
      `\n${ResyncConstants.ServiceName}: the resync of all the schools ended: ${doneCount} done, ${failedCount} failed`
    );
  },

  /**
   * update the records of the schools (ResyncSchoolsService): a new school gets one, a deleted school loses it
   * returns { status, value: a Map of the schools by their id, { id, name } } or { status, error }
   */
  updateRecords: async (_ctx) => {
    // 1. the records, then the schools: in this order a school that is created meanwhile is not taken for a deleted one
    const rRecords = await ResyncSchoolsService.getAllSchoolsIDs(_ctx);
    if (rRecords.error) {
      return rRecords;
    }

    const rSchools = await SchoolsRest.getAll('projection=id,name', _ctx);
    if (rSchools.error) {
      return rSchools;
    }

    const recordsIDs = new Set(rRecords.value);
    const schools = new Map(rSchools.value.map((school) => [school.id, school]));

    // 2. the schools without a record
    const newIDs = [...schools.keys()].filter((id) => !recordsIDs.has(id));
    for (const id of newIDs) {
      await ResyncSchoolsService.postSchoolResync(id, _ctx);
    }

    // 3. the records without a school: these schools are read again, on the primary, before anything of them is deleted
    const otherIDs = rRecords.value.filter((id) => !schools.has(id));

    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rOthers = await SchoolsRest.getAllByIDs(otherIDs, { _id: 0, id: 1, name: 1 }, _ctx, readOptions);
    if (rOthers.error) {
      return rOthers;
    }

    rOthers.value.forEach((school) => schools.set(school.id, school));

    // 4. the deleted schools (the notification of their delete may have been lost)
    const deletedIDs = otherIDs.filter((id) => !schools.has(id));
    for (const id of deletedIDs) {
      await Public.deleteSchool(id, _ctx);
    }

    return { status: 200, value: schools };
  },

  /**
   * the regular works: they are put in the execution queue; when something fails the next time is later
   * (TimerRetryInterval)
   */
  onTimer: async () => {
    let delay = ResyncConstants.TimerInterval;

    try {
      const rNotify = await Public.notifyAllSchools();

      const rResync = await Public.resyncAllSchools();

      const error = rNotify.error || rResync.error;
      if (error) {
        console.log(`\n${ResyncConstants.ServiceName}: some regular works failed, done again later: ${error.message}`);
        delay = ResyncConstants.TimerRetryInterval;
      }
    } catch (e) {
      console.log(`\n${ResyncConstants.ServiceName}: the regular works failed: ${CommonUtils.getLogError(e)}`);
      delay = ResyncConstants.TimerRetryInterval;
    }

    Private.startTimer(delay);
  },

  /**
   * start the timer of the regular works: once, after the delay (in ms); it is started again when they are done
   * every process of the resync service has it, and each school is done by only one process (its lock)
   */
  startTimer: (delay) => {
    clearTimeout(Private.Timer); // an init again (the tests) starts it again

    Private.Timer = setTimeout(Private.onTimer, delay);
    Private.Timer.unref(); // it does not keep the process alive
  },
};

const Public = {
  /**
   * init
   */
  init: async () => {
    Private.startTimer(ResyncConstants.TimerInterval);
  },

  /**
   * delete what the resync service has of a school that was deleted: its failed notifications and its record
   * returns { status, value: true when it had failed notifications } or { status, error } (the first failure)
   */
  deleteSchool: async (schoolID, _ctx) => {
    console.log(`\n${ResyncConstants.ServiceName}: drop the notifications of the deleted school ${schoolID}`);

    const rDrop = await ResyncDatabase.drop({ ..._ctx, tenantID: schoolID });
    const rDelete = await ResyncSchoolsService.deleteSchoolResync(schoolID, _ctx);

    return rDelete.error && !rDrop.error ? rDelete : rDrop;
  },

  /**
   * post (is internal): a service calls it when another service did not get its notification (ResyncRest.post), or for
   * a change that is not notified because very many objects can reference it (ResyncRest.startResync)
   * only the ids are saved; the other service is called with them right after the answer, by the execution queue
   * objInfo: { serviceName, targetServiceName, objs: [{ id, previousID?, schoolsIDs? }] }
   *   serviceName: the service that has the change, it makes this call; targetServiceName: the service that did not get
   *     it
   *   objs: the changed objects; previousID: of an object that got another id, schoolsIDs: of a user, the schools where
   *     it has (or had) the role
   * returns { status, value: count } or { status, error } (the first failure, the next schools are still done)
   * example: { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] }
   */
  post: async (objInfo, _ctx) => {
    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    const { serviceName, targetServiceName, objs } = v.value;

    if (!ResyncTargetsService.isTargetService(serviceName, targetServiceName)) {
      const msg = `${targetServiceName} is not called for the changes of ${serviceName}`;
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // 1. what is saved in each school
    // example: { school1: [{ referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' }] }
    const notificationsBySchool = new Map();
    for (const obj of objs) {
      const notification = {
        referenceServiceName: serviceName,
        targetServiceName,
        referenceID: obj.id,
      };

      if (obj.previousID) {
        notification.previousID = obj.previousID;
      }

      const schoolsIDs = Private.getSchoolsIDs(serviceName, targetServiceName, obj, _ctx);
      for (const schoolID of schoolsIDs) {
        if (!notificationsBySchool.has(schoolID)) {
          notificationsBySchool.set(schoolID, []);
        }
        notificationsBySchool.get(schoolID).push(notification);
      }
    }

    let failure = null; // the first failure (the next schools are still done)
    let savedCount = 0;
    for (const [schoolID, notifications] of notificationsBySchool) {
      // 2. save them, each school has its own collection
      const r = await ResyncNotificationsService.post(notifications, { ..._ctx, tenantID: schoolID });
      if (r.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: failed to save the notifications of ${schoolID}: ${r.error.message}`
        );
        failure ??= r;
        continue;
      }
      savedCount += r.value;

      // 3. execute them
      // the service that has the change is answered now; the timer does a failure again
      /* no await */ Private.putInQueue(Private.Work.Notify, { id: schoolID });
    }

    return failure || { status: 201, value: savedCount };
  },

  /**
   * update all the references of a school, for a request of a portal admin
   * it answers before the work; the work is followed by a job, in the Portal School
   * returns { status: 202, value: { id, jobID } } or { status, error }: 404 for an unknown school, 409 when a resync of
   *   the school is in progress
   */
  resyncOneSchool: async (schoolID, _ctx) => {
    // 1. lock the school
    const rLock = await Private.lockSchool(schoolID, _ctx);
    if (rLock.error) {
      return rLock;
    }
    const { school, lockedSchool } = rLock.value;

    // 2. its job; without a job nothing is done
    const targetServicesNames = ResyncTargetsService.getTargetServicesNames(Private.getCtx(schoolID));
    const rJob = await ResyncJobsService.post(school, targetServicesNames, { ..._ctx });
    if (rJob.error) {
      await ResyncSchoolsService.unlockSchool(lockedSchool, {}, _ctx);
      return rJob;
    }
    const job = rJob.value;

    // 3. raise event for the start
    const target = { id: schoolID, name: school.name, type: ResyncConstants.Type };
    await EventsRest.raiseEventForObject(ResyncConstants.ServiceName, Private.Action.Start, target, {}, _ctx);

    // 4. do the work
    // it can take minutes; the admin who asked for it is answered now, and the job shows the progress
    /* no await */ Private.resyncLockedSchool(lockedSchool, job, { isRegular: false });

    return { status: 202, value: { id: schoolID, jobID: job.id } };
  },

  /**
   * update all the references of all the schools, also of the pending and the disabled ones, for a request of a portal
   * admin
   * it answers before the work; the work is followed by a job in the Portal School, with an inner job for each school
   * (several jobs, one after the other, for more than MaxInnerJobs schools)
   * returns { status: 202, value: { jobID } } or { status, error }: 409 when a resync of all the schools is in progress
   */
  startResyncAllSchools: async (_ctx) => {
    // 1. only one at a time; two that start at the same moment are not a problem, a school is still locked by only one
    const rInProgress = await ResyncJobsService.isAllSchoolsJobInProgress(_ctx);
    if (rInProgress.error) {
      return rInProgress;
    }
    if (rInProgress.value) {
      const msg = 'The resync of all the schools is already in progress';
      return { status: 409, error: { message: msg, error: new Error(msg) } };
    }

    // 2. the schools
    const rSchools = await SchoolsRest.getAll('projection=id,name', _ctx);
    if (rSchools.error) {
      return rSchools;
    }

    // 3. the job; without a job nothing is done
    const jobCtx = { ..._ctx };
    const rJob = await Private.postAllSchoolsJob(rSchools.value, 1, jobCtx);
    if (rJob.error) {
      return rJob;
    }

    // 4. raise event for the start; its target is the Portal School, where the portal admin works
    const target = { id: _ctx.tenantID, name: _ctx.tenantName || _ctx.tenantID, type: ResyncConstants.Type };
    await EventsRest.raiseEventForObject(ResyncConstants.ServiceName, Private.Action.StartAll, target, {}, _ctx);

    // 5. do the work
    // it can take hours; the admin who asked for it is answered now, and the job shows the progress
    /* no await */ Private.doResyncAllSchools(rSchools.value, rJob.value, jobCtx);

    return { status: 202, value: { jobID: rJob.value.id } };
  },

  /**
   * regular work: notify the target services again, for the notifications that are still saved; the schools are put in
   * the execution queue one after the other
   * returns { status, value: count of schools } or { status, error } (the first failure, the next ones are still done)
   */
  notifyAllSchools: async () => {
    const rSchools = await ResyncSchoolsService.getAllSchoolsWithNotifications(Private.getCtx(null));
    if (rSchools.error) {
      return rSchools;
    }

    let failure = null; // the first failure (the next schools are still done)
    for (const { id } of rSchools.value) {
      const r = await Private.putInQueue(Private.Work.Notify, { id });
      if (r.error) {
        failure ??= r;
      }
    }

    return failure || { status: 200, value: rSchools.value.length };
  },

  /**
   * regular work: update all the references of the schools whose time has come, each school every 7 days; the schools are
   * put in the execution queue one after the other: all of them at once would load the database too much
   * returns { status, value: count of schools } or { status, error } (the first failure, the next ones are still done)
   */
  resyncAllSchools: async () => {
    // 1. every school has a record with the time of its last resync
    const rSchools = await Private.updateRecords(Private.getCtx(null));
    if (rSchools.error) {
      return rSchools;
    }

    // 2. the schools whose time has come
    const rToResync = await ResyncSchoolsService.getAllSchoolsToResync(Private.getCtx(null));
    if (rToResync.error) {
      return rToResync;
    }
    const schools = rToResync.value.map(({ id }) => rSchools.value.get(id)).filter((school) => school);

    // 3. their resync
    let failure = null; // the first failure (the next schools are still done)
    for (const school of schools) {
      const r = await Private.putInQueue(Private.Work.Resync, school);
      if (r.error) {
        failure ??= r;
      }
    }

    return failure || { status: 200, value: schools.length };
  },
};

module.exports = { ...Public, Validators, Constants: ResyncConstants };
