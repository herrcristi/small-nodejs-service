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
 * 3. the queue calls the students service right after it (resyncSchool):
 *    resync({ job, referenceServiceName: 'classes', referenceIDs: ['math'] })
 * 4. the students service reads math from the classes service, as it is now, and updates classes[] of its own students
 * 5. the resync service sees the end of this work in its job, and removes the saved notification
 *
 * so the service with the change calls the resync service, the resync service calls the services that reference the
 * change, and each of them updates its own objects: the resync service never writes the objects of another service
 *
 * everything goes through the execution queue: what there is to do is saved in the database first, and the queue is
 * only a signal, with the id of the school. When its turn comes, all that is saved for the school at that moment is
 * done together (resyncSchool), so many small changes need only a few calls, and nothing is lost when the process stops
 * - a received change: its school is put in the queue as soon as it is saved
 * - the resync of all the references of a school (ResyncAllService), also of the ones whose notification could not even
 *   be saved: every 7 days, or when a portal admin asks for it (resyncOneSchool, startResyncAllSchools). It also does
 *   the notifications that were saved before it
 * - a timer looks every minute for what is still saved: the service was still stopped, or a process has stopped
 *   (notifyAllSchools, resyncAllSchools). When something fails the next time is in 3 minutes, and it is done again
 *   until it succeeds (what an admin asked for is not done again, its job shows the failure)
 *
 * the changes of 10 schools are done at the same time, but the resync of all the references of several schools is given
 * to the queue one school after the other, because it reads all their objects. So the queue has two works: a received
 * change does not start the resync of a school that still waits for its turn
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
   * if the schools with a saved resync are done now by this process (resyncAllSchools)
   */
  IsResyncingAllSchools: false,

  /**
   * the works of the execution queue
   */
  Work: {
    Notify: 'notify', // the saved notifications of a school
    Resync: 'resync', // everything that is saved for a school: the resync of all its references, and its notifications
  },

  /**
   * the execution queue: the entries that wait, the first one is the next, and the count of the ones that are executed
   * an entry: { work, schoolID, promise, resolve } (putInQueue)
   */
  Queue: [],
  RunningQueueEntriesCount: 0,

  /**
   * put a school in the execution queue, after what there is to do was saved; it is done now, or after the ones that
   * wait before it
   * work: one of Private.Work
   * returns a promise of the result of the work: { status, value } or { status, error }; it is never rejected
   */
  putInQueue: (work, schoolID) => {
    // 1. the same entry waits already: it will also do what was just saved
    // example: 50 changes of the school A while the queue is full: one entry for all of them
    const sameEntry = Private.Queue.find((entry) => entry.work === work && entry.schoolID === schoolID);
    if (sameEntry) {
      return sameEntry.promise;
    }

    // 2. a new one
    const { promise, resolve } = Promise.withResolvers();
    Private.Queue.push({ work, schoolID, promise, resolve });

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
      const { work, schoolID, resolve } = Private.Queue.shift();
      const r = await Private.resyncSchool(work, schoolID);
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
   * do what is saved for a school, until nothing is left; it never throws
   * work: Notify: only its notifications, Resync: also the resync of all its references
   * what has failed stays saved, for the next time
   * returns { status, value: true } or { status, error } (the first failure of what must be done again later)
   */
  resyncSchool: async (work, schoolID) => {
    const _ctx = Private.getCtx(schoolID);
    const isResync = work === Private.Work.Resync;

    try {
      for (;;) {
        // 1. only one work at a time
        // 409: nothing is saved anymore, or another work has the school now, 404: it was deleted
        const rLock = isResync
          ? await ResyncSchoolsService.lockSchoolForResync(schoolID, _ctx)
          : await ResyncSchoolsService.lockSchoolForNotifications(schoolID, _ctx);

        // the resync is still saved, so the other work only notifies: wait for its end
        if (isResync && rLock.status === 409) {
          const rWaits = await ResyncSchoolsService.isSchoolWaitingForResync(schoolID, _ctx);
          if (rWaits.value) {
            await CommonUtils.sleep(ResyncConstants.LockRetryInterval);
            continue;
          }
        }

        // the other work also does what was saved meanwhile (step 5)
        if ([404, 409].includes(rLock.status)) {
          console.log(`\n${ResyncConstants.ServiceName}: ${schoolID} has nothing to ${work} now: ${rLock.status}`);
          return { status: 200, value: true };
        }
        if (rLock.error) {
          return rLock;
        }
        const lockedSchool = rLock.value;
        const objInfo = {}; // what changes in the record of the school
        let failure = null;

        // 2. the resync of all its references; the notifications that were saved before it are done with it
        if (isResync) {
          const rAll = await ResyncAllService.resyncAll(lockedSchool, _ctx);
          if (rAll.error) {
            failure = rAll;
            objInfo.waitingResyncTimestamp = new Date().toISOString();
          } else if (rAll.value) {
            objInfo.lastResyncTimestamp = rAll.value; // the next regular one is in 7 days
          }
        }

        // 3. its notifications
        const rNotify = await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx);
        if (rNotify.error) {
          failure ??= rNotify;
          objInfo.hasNotifications = true;
        }

        // 4. unlock the school
        await ResyncSchoolsService.unlockSchool(lockedSchool, objInfo, _ctx);
        const result = failure ? `failed, done again later: ${failure.error.message}` : 'done';
        console.log(`\n${ResyncConstants.ServiceName}: ${work} ${schoolID}: ${result}`);

        if (failure) {
          return failure;
        }

        // 5. again, for what was saved meanwhile
        // example: the school A is renamed, then the school B while the users of A are updated: B found the lock of A
      }
    } catch (e) {
      // the lock expires after LockTime, then it is done again
      console.log(`\n${ResyncConstants.ServiceName}: ${work} ${schoolID} failed: ${CommonUtils.getLogError(e)}`);
      return { status: 500, error: { message: e.message, error: e } };
    }
  },

  /**
   * create the job of the resync of all the references of a school, and save the resync; then the school can be put in
   * the queue
   * school: { id, name }
   * options: { isRegular } see ResyncAllService.post
   * _ctx: the context of who asked for it, the job is in this school
   * returns { status, value: { jobID } } or { status, error }: without a job nothing is saved
   */
  postResync: async (school, options, _ctx) => {
    // 1. the job
    const schoolCtx = Private.getCtx(school.id);
    const targetServicesNames = ResyncTargetsService.getTargetServicesNames(schoolCtx);
    const rJob = await ResyncJobsService.post(school, targetServicesNames, _ctx);
    if (rJob.error) {
      return rJob;
    }
    const { id: jobID, innerJobs } = rJob.value;

    // 2. save it
    const r = await ResyncAllService.post(innerJobs, options, schoolCtx);
    if (r.error) {
      await ResyncJobsService.endAll(innerJobs, JobsRest.Constants.State.Failed);
      return r;
    }

    return { status: 201, value: { jobID } };
  },

  /**
   * save the regular resync of a school whose time has come; its job is in the school
   * school: { id, name }, lastResyncTimestamp: the last resync of the school
   * returns { status, value: true, or false when another process has saved it } or { status, error }
   */
  postRegularResync: async (school, lastResyncTimestamp) => {
    const _ctx = Private.getCtx(school.id);

    // 1. only one process saves it; 404: the school was deleted
    const rStart = await ResyncSchoolsService.startSchoolRegularResync(school.id, _ctx);
    if ([404, 409].includes(rStart.status)) {
      console.log(`\n${ResyncConstants.ServiceName}: ${school.id} is not resynced now: ${rStart.status}`);
      return { status: 200, value: false };
    }
    if (rStart.error) {
      return rStart;
    }

    // 2. save it
    const r = await Private.postResync(school, { isRegular: true }, _ctx);
    if (r.error) {
      await ResyncSchoolsService.undoSchoolRegularResync(school.id, lastResyncTimestamp, _ctx);
      return r;
    }

    return { status: 200, value: true };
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
   * save the resync of all the schools, then do it
   * schools: [{ id, name }], firstJob: the job of the first part (postAllSchoolsJob)
   * _ctx: the context of the portal admin who asked for it
   * it never throws: nobody waits for it
   */
  doResyncAllSchools: async (schools, firstJob, _ctx) => {
    try {
      const partsCount = Math.ceil(schools.length / JobsRest.Constants.MaxInnerJobs);
      let job = firstJob;

      for (let part = 1; part <= partsCount; part++) {
        // 1. the job of the next part
        if (part > 1) {
          const rJob = await Private.postAllSchoolsJob(schools, part, _ctx);
          if (rJob.error) {
            console.log(
              `\n${ResyncConstants.ServiceName}: the resync of all the schools stops at part ${part}: ${rJob.error.message}`
            );
            break;
          }
          job = rJob.value;
        }

        // 2. its schools; one that can not be saved is not done, its job shows it
        for (const { schoolID, innerJobs } of job.schoolsJobs) {
          const r = await ResyncAllService.post(innerJobs, { isRegular: false }, Private.getCtx(schoolID));
          if (r.error) {
            console.log(
              `\n${ResyncConstants.ServiceName}: the resync of ${schoolID} was not saved: ${r.status} ${r.error.message}`
            );
            await ResyncJobsService.endAll(innerJobs, JobsRest.Constants.State.Failed);
          }
        }
      }

      // 3. do them; when this process already does the schools with a saved resync, it also takes these ones
      await Public.resyncAllSchools();
    } catch (e) {
      // what was saved is done by the timer
      console.log(
        `\n${ResyncConstants.ServiceName}: the resync of all the schools failed: ${CommonUtils.getLogError(e)}`
      );
    }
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
   * put every school with a saved resync in the execution queue, one after the other (resyncAllSchools)
   * returns { status, value: count of schools } or { status, error } (the first failure, the next ones are still done)
   */
  resyncSchoolsOneByOne: async () => {
    const _ctx = Private.getCtx(null);
    let failure = null; // the first failure (the next schools are still done)

    // 1. every school has a record with the time of its last resync
    const rSchools = await Private.updateRecords(_ctx);
    if (rSchools.error) {
      return rSchools;
    }

    // 2. save the resync of the schools whose time has come
    const rToResync = await ResyncSchoolsService.getAllSchoolsToResync(_ctx);
    if (rToResync.error) {
      return rToResync;
    }

    for (const { id, lastResyncTimestamp } of rToResync.value) {
      const school = rSchools.value.get(id);
      if (!school) {
        continue; // it was just deleted
      }

      const rPost = await Private.postRegularResync(school, lastResyncTimestamp);
      if (rPost.error) {
        failure ??= rPost;
      }
    }

    // 3. the schools that wait, each one once; the next one is read only when the one before is done, so it can be one
    // that was saved meanwhile, and it is not one that another process has done
    const doneSchoolsIDs = [];
    for (;;) {
      const rNext = await ResyncSchoolsService.getNextSchoolWaitingForResync(doneSchoolsIDs, _ctx);
      if (rNext.error) {
        return failure || rNext;
      }

      if (!rNext.value) {
        break; // these were all
      }

      const { id } = rNext.value;
      const r = await Private.putInQueue(Private.Work.Resync, id);
      if (r.error) {
        failure ??= r;
      }
      doneSchoolsIDs.push(id);
    }

    return failure || { status: 200, value: doneSchoolsIDs.length };
  },

  /**
   * the regular works: what is still saved is put in the execution queue; when something fails the next time is later
   * (TimerRetryInterval)
   */
  onTimer: async () => {
    let delay = ResyncConstants.TimerInterval;

    try {
      const rNotify = await Public.notifyAllSchools();
      if (rNotify.error) {
        console.log(
          `\n${ResyncConstants.ServiceName}: some notifications failed, done again later: ${rNotify.error.message}`
        );
        delay = ResyncConstants.TimerRetryInterval;
      }
    } catch (e) {
      console.log(`\n${ResyncConstants.ServiceName}: the notifications failed: ${CommonUtils.getLogError(e)}`);
      delay = ResyncConstants.TimerRetryInterval;
    }

    Private.startTimer(delay);

    // it can take hours, and the next notifications do not wait for it; after a failure it starts the timer again
    /* no await */ Public.resyncAllSchools();
  },

  /**
   * start the timer of the regular works: once, after the delay (in ms); a timer that waits is replaced
   * every process of the resync service has it, and each school is done by only one process (its lock)
   */
  startTimer: (delay) => {
    clearTimeout(Private.Timer);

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
   * delete what the resync service has of a school that was deleted: its failed notifications, its saved resync and its
   * record
   * returns { status, value: true when it had something saved } or { status, error } (the first failure)
   */
  deleteSchool: async (schoolID, _ctx) => {
    console.log(`\n${ResyncConstants.ServiceName}: drop the notifications of the deleted school ${schoolID}`);

    // the jobs of a resync that waits: nobody does it anymore; after a failure the jobs service cancels them later
    const rJobs = await ResyncAllService.endAllJobs({ ..._ctx, tenantID: schoolID });
    if (rJobs.error) {
      console.log(
        `\n${ResyncConstants.ServiceName}: the jobs of the deleted school ${schoolID} were not ended: ${rJobs.error.message}`
      );
    }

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
      /* no await */ Private.putInQueue(Private.Work.Notify, schoolID);
    }

    return failure || { status: 201, value: savedCount };
  },

  /**
   * update all the references of a school, for a request of a portal admin
   * it is saved, and it answers before the work; the work is followed by a job, in the Portal School
   * returns { status: 202, value: { id, jobID } } or { status, error }: 404 for an unknown school, 409 when a resync of
   *   the school waits or is in progress
   */
  resyncOneSchool: async (schoolID, _ctx) => {
    // 1. the school, its name is shown in the job and in the event
    const rSchool = await SchoolsRest.getOne(schoolID, { id: 1, name: 1 }, _ctx);
    if (rSchool.error) {
      return rSchool;
    }
    const school = rSchool.value;

    // 2. only one at a time; two that start at the same moment are not a problem, they are done one after the other
    const rInProgress = await ResyncAllService.isInProgress(Private.getCtx(schoolID));
    if (rInProgress.error) {
      return rInProgress;
    }

    if (rInProgress.value) {
      const msg = 'The resync of this school is already in progress';
      return { status: 409, error: { message: msg, error: new Error(msg) } };
    }

    // 3. save it, with its job
    const rPost = await Private.postResync(school, { isRegular: false }, { ..._ctx });
    if (rPost.error) {
      return rPost;
    }

    // 4. raise event for the start
    const target = { id: schoolID, name: school.name, type: ResyncConstants.Type };
    await EventsRest.raiseEventForObject(ResyncConstants.ServiceName, Private.Action.Start, target, {}, _ctx);

    // 5. do it
    // it can take minutes; the admin who asked for it is answered now, and the job shows the progress
    /* no await */ Private.putInQueue(Private.Work.Resync, schoolID);

    return { status: 202, value: { id: schoolID, jobID: rPost.value.jobID } };
  },

  /**
   * update all the references of all the schools, also of the pending and the disabled ones, for a request of a portal
   * admin
   * it answers before the work; the work is followed by a job in the Portal School, with an inner job for each school
   * (several jobs for more than MaxInnerJobs schools)
   * returns { status: 202, value: { jobID } } or { status, error }: 409 when a resync of all the schools is in progress
   */
  startResyncAllSchools: async (_ctx) => {
    // 1. only one at a time; two that start at the same moment are not a problem, a school is still done by only one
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
      const r = await Private.putInQueue(Private.Work.Notify, id);
      if (r.error) {
        failure ??= r;
      }
    }

    return failure || { status: 200, value: rSchools.value.length };
  },

  /**
   * regular work: do the saved resyncs of the schools, one school after the other: all of them at once would load the
   * database too much
   * - the schools whose time has come, each school every 7 days: their resync is saved now
   * - the ones that were saved before: an admin asked for all the schools, some services have failed, or a process has
   *   stopped
   * only once at a time in this process; several processes (pods) share the schools. It never throws
   * returns { status, value: count of schools } or { status, error } (the first failure, the next ones are still done)
   */
  resyncAllSchools: async () => {
    if (Private.IsResyncingAllSchools) {
      return { status: 200, value: 0 };
    }

    Private.IsResyncingAllSchools = true;
    let r = null;
    try {
      r = await Private.resyncSchoolsOneByOne();
    } catch (e) {
      r = { status: 500, error: { message: e.message, error: e } };
    }
    Private.IsResyncingAllSchools = false;

    // the next time is later
    if (r.error) {
      console.log(`\n${ResyncConstants.ServiceName}: some resyncs failed, done again later: ${r.error.message}`);
      Private.startTimer(ResyncConstants.TimerRetryInterval);
    }

    return r;
  },
};

module.exports = { ...Public, Validators, Constants: ResyncConstants };
