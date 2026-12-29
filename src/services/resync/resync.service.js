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
 * 2. the resync service saves the id of the class and the service to call (ResyncNotificationsService.post)
 * 3. every minute, until it succeeds, the resync service calls the students service (notifyAllSchools):
 *    resync({ job, referenceServiceName: 'classes', referenceIDs: ['math'] })
 * 4. the students service reads math from the classes service, as it is now, and updates classes[] of its own students
 * 5. the resync service sees the end of this work in its job, and removes the saved notification
 *
 * so the service with the change calls the resync service, the resync service calls the services that reference the
 * change, and each of them updates its own objects: the resync service never writes the objects of another service
 *
 * a notification that could not even be saved: all the references of each school are updated every 7 days
 * (resyncAllSchools), or when an admin asks for it (resyncOneSchool), see ResyncAllService
 * 1. when it is done, the notifications that were saved before it are deleted: their references are updated
 * 2. the school is notified right after it (notifyOneSchool), for the notifications that were saved meanwhile
 * 3. the services that failed are called again every minute, until they succeed
 *
 * not done yet:
 * - step 4 of the example: the resync function of each target service is a placeholder, it ends its job without updating
 *   anything
 */
const Joi = require('joi');

const CommonUtils = require('../../core/utils/common.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const EventsRest = require('../rest/events.rest.js');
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
  },

  /**
   * the timers of the regular works, and if each of them still runs from the last time
   *   notify: the saved notifications (notifyAllSchools), resync: all the references (resyncAllSchools)
   *   they are two, because the resync of a large school takes long, and the notifications of the others do not wait
   */
  Timers: { notify: null, resync: null },
  IsRunning: { notify: false, resync: false },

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
    const isSchools = serviceName === SchoolsRest.Constants.ServiceName;
    const isUsersAuth = targetServiceName === UsersAuthRest.Constants.ServiceName;
    if (isSchools || isUsersAuth) {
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
   * what has failed stays saved, and it is done again the next minute
   */
  notifyOneSchool: async (schoolID) => {
    const _ctx = Private.getCtx(schoolID);

    try {
      // 1. only one process at a time; 409: it has no notifications, or another process works on it now
      const rLock = await ResyncSchoolsService.lockToNotify(schoolID, _ctx);
      if (rLock.error) {
        console.log(`\n${ResyncConstants.ServiceName}: ${schoolID} is not notified now: ${rLock.status}`);
        return;
      }
      const lockedSchool = rLock.value;

      // 2. notify, then unlock the school
      const r = await ResyncNotificationsService.notifyAll(lockedSchool, _ctx);
      await ResyncSchoolsService.unlock(lockedSchool, r.error ? { hasNotifications: true } : {}, _ctx);

      const result = r.error ? `failed, again in a minute: ${r.error.message}` : `${r.value} objects were changed`;
      console.log(`\n${ResyncConstants.ServiceName}: the notifications of ${schoolID}: ${result}`);
    } catch (e) {
      // the lock expires after LockTime, then it is done again
      console.log(
        `\n${ResyncConstants.ServiceName}: the notifications of ${schoolID} failed: ${CommonUtils.getLogError(e)}`
      );
    }
  },

  /**
   * update all the references of a school that was locked for it, then unlock the school
   * lockedSchool: the value of ResyncSchoolsService.lock, job: the value of ResyncJobsService.post
   * it never throws (nobody waits for it after a request)
   */
  resyncLockedSchool: async (lockedSchool, job) => {
    const { id: schoolID } = lockedSchool;
    const _ctx = Private.getCtx(schoolID);

    try {
      // 1. the work, then unlock the school with the result
      const result = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
      await ResyncSchoolsService.unlock(lockedSchool, result, _ctx);
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${schoolID} ended: ${JSON.stringify(result)}`);
    } catch (e) {
      // the lock expires after LockTime, then the regular resync does it again (lastResyncTimestamp did not change)
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${schoolID} failed: ${CommonUtils.getLogError(e)}`);
      return;
    }

    // 2. the notifications that were saved meanwhile
    await Private.notifyOneSchool(schoolID);
  },

  /**
   * lock a school for the resync that an admin asked for
   * returns { status, value: lockedSchool } or { status, error }: 409 when another work on the school is in progress
   */
  lockSchool: async (schoolID, _ctx) => {
    let r = await ResyncSchoolsService.lock(schoolID, _ctx);

    // a new school has no record until the next regular work (updateRecords)
    if (r.status === 404) {
      const rPost = await ResyncSchoolsService.postResync(schoolID, _ctx);
      r = rPost.error ? rPost : await ResyncSchoolsService.lock(schoolID, _ctx);
    }

    if (r.status === 409) {
      const msg = 'The resync of this school is already in progress';
      return { status: 409, error: { message: msg, error: new Error(msg) } };
    }

    return r;
  },

  /**
   * update the records of the schools (ResyncSchoolsService): a new school gets one, a deleted school loses it
   * returns { status, value: a Map of the schools by their id, { id, name } } or { status, error }
   */
  updateRecords: async (_ctx) => {
    // 1. the records, then the schools: in this order a school that is created meanwhile is not taken for a deleted one
    const rRecords = await ResyncSchoolsService.getAllIDs(_ctx);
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
      await ResyncSchoolsService.postResync(id, _ctx);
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
   * the timer of the saved notifications, every TimerInterval
   */
  onNotifyTimer: async () => {
    // the last time still runs
    if (Private.IsRunning.notify) {
      return;
    }

    Private.IsRunning.notify = true;
    try {
      const r = await Public.notifyAllSchools();
      if (r.error) {
        console.log(`\n${ResyncConstants.ServiceName}: the schools were not notified: ${r.error.message}`);
      }
    } catch (e) {
      console.log(`\n${ResyncConstants.ServiceName}: the schools were not notified: ${CommonUtils.getLogError(e)}`);
    } finally {
      Private.IsRunning.notify = false;
    }
  },

  /**
   * the timer of the resync of all the references, every TimerInterval
   */
  onResyncTimer: async () => {
    // the last time still runs
    if (Private.IsRunning.resync) {
      return;
    }

    Private.IsRunning.resync = true;
    try {
      const r = await Public.resyncAllSchools();
      if (r.error) {
        console.log(`\n${ResyncConstants.ServiceName}: the schools were not resynced: ${r.error.message}`);
      }
    } catch (e) {
      console.log(`\n${ResyncConstants.ServiceName}: the schools were not resynced: ${CommonUtils.getLogError(e)}`);
    } finally {
      Private.IsRunning.resync = false;
    }
  },

  /**
   * start the timers; every process of the resync service has them, and each school is done by only one process (its
   * lock)
   */
  startTimers: () => {
    // an init again (the tests) starts them again
    clearInterval(Private.Timers.notify);
    clearInterval(Private.Timers.resync);

    Private.Timers.notify = setInterval(Private.onNotifyTimer, ResyncConstants.TimerInterval);
    Private.Timers.resync = setInterval(Private.onResyncTimer, ResyncConstants.TimerInterval);

    // they do not keep the process alive
    Private.Timers.notify.unref();
    Private.Timers.resync.unref();
  },
};

const Public = {
  /**
   * init
   */
  init: async () => {
    Private.startTimers();
  },

  /**
   * delete what the resync service has of a school that was deleted: its failed notifications and its record
   * returns { status, value: true when it had failed notifications } or { status, error } (the first failure)
   */
  deleteSchool: async (schoolID, _ctx) => {
    console.log(`\n${ResyncConstants.ServiceName}: drop the notifications of the deleted school ${schoolID}`);

    const rDrop = await ResyncDatabase.drop({ ..._ctx, tenantID: schoolID });
    const rDelete = await ResyncSchoolsService.delete(schoolID, _ctx);

    return rDelete.error && !rDrop.error ? rDelete : rDrop;
  },

  /**
   * post (is internal): a service calls it when another service did not get its notification (ResyncRest.post)
   * only the ids are saved; the other service is called with them later (notifyAllSchools)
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

    if (!ResyncTargetsService.isTarget(serviceName, targetServiceName)) {
      const msg = `${targetServiceName} is not called for the changes of ${serviceName}`;
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // 1. what is saved in each school
    // example: { school1: [{ referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' }] }
    const notificationsBySchool = new Map();
    for (const obj of objs) {
      const notification = { referenceServiceName: serviceName, targetServiceName, referenceID: obj.id };
      if (obj.previousID) {
        notification.previousID = obj.previousID;
      }

      for (const schoolID of Private.getSchoolsIDs(serviceName, targetServiceName, obj, _ctx)) {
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
    }

    return failure || { status: 201, value: savedCount };
  },

  /**
   * update all the references of a school now, for a request of its school admin, or of a portal admin
   * it answers before the work; the work is followed by a job, in the school of the request (of a portal admin: the
   * Portal School)
   * returns { status: 202, value: { id, jobID } } or { status, error }: 404 for an unknown school, 409 when a resync of
   *   the school is in progress
   */
  resyncOneSchool: async (schoolID, _ctx) => {
    // 1. the school, its name is shown in the job and in the event
    const rSchool = await SchoolsRest.getOne(schoolID, { id: 1, name: 1 }, _ctx);
    if (rSchool.error) {
      return rSchool;
    }
    const school = rSchool.value;

    // 2. only one resync of a school at a time
    const rLock = await Private.lockSchool(schoolID, _ctx);
    if (rLock.error) {
      return rLock;
    }
    const lockedSchool = rLock.value;

    // 3. its job; without a job nothing is done now, the regular resync does it later
    const targetsNames = ResyncTargetsService.getTargetsNames(Private.getCtx(schoolID));
    const rJob = await ResyncJobsService.post(school, targetsNames, { ..._ctx });
    if (rJob.error) {
      await ResyncSchoolsService.unlock(lockedSchool, {}, _ctx);
      return rJob;
    }

    // 4. raise event for the start
    const target = { id: schoolID, name: school.name, type: ResyncConstants.Type };
    await EventsRest.raiseEventForObject(ResyncConstants.ServiceName, Private.Action.Start, target, {}, _ctx);

    // 5. do the work
    // it can take minutes; the admin who asked for it is answered now, and the job shows the progress
    /* no await */ Private.resyncLockedSchool(lockedSchool, rJob.value);

    return { status: 202, value: { id: schoolID, jobID: rJob.value.id } };
  },

  /**
   * regular work: notify the target services again, for the saved notifications of all the schools, a school after the
   * other
   * returns { status, value: count of schools } or { status, error }
   */
  notifyAllSchools: async () => {
    const rSchools = await ResyncSchoolsService.getAllToNotify(Private.getCtx(null));
    if (rSchools.error) {
      return rSchools;
    }

    for (const { id } of rSchools.value) {
      await Private.notifyOneSchool(id);
    }

    return { status: 200, value: rSchools.value.length };
  },

  /**
   * regular work: update all the references of the schools whose time has come (each school every 7 days, or every
   * minute after a failure), a school after the other
   * returns { status, value: count of schools } or { status, error }
   */
  resyncAllSchools: async () => {
    // 1. every school has a record with the time of its last resync
    const rSchools = await Private.updateRecords(Private.getCtx(null));
    if (rSchools.error) {
      return rSchools;
    }

    // 2. the schools whose time has come
    const rToResync = await ResyncSchoolsService.getAllToResync(Private.getCtx(null));
    if (rToResync.error) {
      return rToResync;
    }

    const schools = rToResync.value.map(({ id }) => rSchools.value.get(id)).filter((school) => school);

    for (const school of schools) {
      const _ctx = Private.getCtx(school.id);

      // 3. only one process does it; 409: another process has it, or has just done it
      const rLock = await ResyncSchoolsService.lockToResync(school.id, _ctx);
      if (rLock.error) {
        console.log(`\n${ResyncConstants.ServiceName}: ${school.id} is not resynced now: ${rLock.status}`);
        continue;
      }
      const lockedSchool = rLock.value;

      // 4. all the services, or only the ones that failed the last time (the others do not read all their objects again
      // every minute)
      const allNames = ResyncTargetsService.getTargetsNames(_ctx);
      const failedNames = allNames.filter((name) => lockedSchool.failedTargets?.includes(name));
      const isRetry = failedNames.length > 0;

      // 5. its job, in the school; without a job nothing is done now, it is done the next time
      const targetsNames = isRetry ? failedNames : allNames;
      const rJob = await ResyncJobsService.post(school, targetsNames, _ctx, { isRetry });
      if (rJob.error) {
        await ResyncSchoolsService.unlock(lockedSchool, {}, _ctx);
        continue;
      }

      // 6. the work
      await Private.resyncLockedSchool(lockedSchool, rJob.value);
    }

    return { status: 200, value: schools.length };
  },
};

module.exports = { ...Public, Validators, Constants: ResyncConstants };
