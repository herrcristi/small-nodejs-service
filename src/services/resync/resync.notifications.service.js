/**
 * Resync notifications service: saves the failed notifications, and notifies the target services again
 *
 * example: the class math was renamed; the students service and the schedules service did not get its notification
 * 1. the classes service has the change: it calls the resync service for each of them, and the resync service saves
 *    (post) only the id of the class (the class may change again, or be deleted, before it is sent) and the service to
 *    call:
 *      { id: 'N1', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' }
 *      { id: 'N2', referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' }
 * 2. each target service is notified by itself (notifyTargetService), at the same time as the others; for the students:
 *    a. lock the students service of the school, so no other work calls it
 *    b. read its next notifications, 5000 at most: N1
 *    c. call it with the ids: resync({ job, referenceServiceName: 'classes', referenceIDs: ['math'] })
 *       it reads the class from the classes service, as it is now, and updates its own objects
 *    d. delete N1, then again from b, until none is left
 *    e. unlock it
 * 3. the schedules service is stopped: N2 stays saved, and only the schedules service is called again later
 *
 * the same collection also has the saved resyncs of all the references of the school (ResyncAllService), that have no
 * referenceServiceName
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const UsersRest = require('../rest/users.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncJobsService = require('./resync.jobs.service.js');
const ResyncLocksService = require('./resync.locks.service.js');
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
   * enum the saved notifications of a target service, ChunkSize at a time
   * filter: { previousID } which ones (see notifyAll)
   * iterator: {} the first time, then the same one each time (DbOpsUtils.enumAll)
   * returns { status, value: [notifications] } or { status, error }
   *   value: the next ones, empty when all of them were given
   */
  enumAll: async (config, targetServiceName, filter, iterator, _ctx) => {
    const enumFilter = {
      filter: {
        targetServiceName,
        // only known services: a service can be renamed or removed after its notifications were saved
        referenceServiceName: { $in: ResyncTargetsService.getServicesNames() },
        ...filter,
      },
      projection: { _id: 0, id: 1, referenceServiceName: 1, referenceID: 1, previousID: 1 },
    };

    const options = {
      chunkSize: ResyncConstants.Limits.ChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };

    return await DbOpsUtils.enumAll(config, enumFilter, iterator, _ctx, options);
  },

  /**
   * group some notifications of a target service by the service that has the changes: the target service is called once
   * for all the notifications of a group
   * notifications: [{ id, referenceServiceName, referenceID, previousID? }]
   * returns [{ referenceServiceName, referenceIDs, previousIDs, notificationsIDs }]
   *   referenceIDs: the changed objects, each one once
   *   previousIDs: the ones that got another id: [{ id: 'new id of jane', previousID: 'old id of jane' }]
   *   notificationsIDs: the notifications of the group
   * example: the class math was renamed twice, and the students service did not get both notifications
   *   notifications: [
   *     { id: 'N1', referenceServiceName: 'classes', referenceID: 'math' },
   *     { id: 'N2', referenceServiceName: 'classes', referenceID: 'math' },
   *   ]
   *   returns: [
   *     { referenceServiceName: 'classes', referenceIDs: ['math'], previousIDs: [], notificationsIDs: ['N1', 'N2'] },
   *   ]
   */
  groupByReferenceServices: (notifications) => {
    // 1. the groups, by the name of the service that has the changes
    // example: { classes: { referenceIDs: Set('math'), ... }, groups: { ... } }
    const groups = {};
    for (const { id, referenceServiceName, referenceID, previousID } of notifications) {
      const group = (groups[referenceServiceName] ??= {
        referenceServiceName,
        referenceIDs: new Set(),
        previousIDs: [],
        notificationsIDs: [],
      });

      group.referenceIDs.add(referenceID);
      group.notificationsIDs.push(id);
      if (previousID) {
        group.previousIDs.push({ id: referenceID, previousID });
      }
    }

    // 2. in the order of the services: the changed users are done before the changed groups, ...
    const servicesNames = ResyncTargetsService.getServicesNames();
    const getOrder = ({ referenceServiceName }) => servicesNames.indexOf(referenceServiceName);
    const sortedGroups = Object.values(groups).sort((a, b) => getOrder(a) - getOrder(b));

    return sortedGroups.map((group) => ({ ...group, referenceIDs: [...group.referenceIDs] }));
  },

  /**
   * call a target service for some changed objects of another one, and wait for the end of its work
   * lockedTargetService: the target service, locked by this work (ResyncLocksService.lockForNotifications)
   * notifications: { referenceServiceName, referenceIDs, previousIDs } (groupByReferenceServices)
   * returns { status, value: count of the changed objects } or { status, error }
   */
  callTargetService: async (lockedTargetService, targetServiceName, notifications, _ctx) => {
    const { referenceServiceName, referenceIDs, previousIDs } = notifications;
    console.log(
      `\n${ResyncConstants.ServiceName}: ${targetServiceName} is notified of ${referenceIDs.length} ${referenceServiceName}`
    );

    // the schools: only the users service references them, the others only drop the collections of a deleted school
    const isSchoolsService = referenceServiceName === SchoolsRest.Constants.ServiceName;
    if (isSchoolsService && targetServiceName !== UsersRest.Constants.ServiceName) {
      return await ResyncTargetsService.notifyDeletedSchools(targetServiceName, referenceIDs, _ctx);
    }

    // the job of the work, then the call
    const rJob = await ResyncJobsService.postInternal(targetServiceName, _ctx);
    if (rJob.error) {
      return rJob;
    }

    const referencesInfo = { referenceServiceName, referenceIDs, previousIDs };
    return await ResyncTargetsService.resyncTargetService(lockedTargetService, rJob.value, referencesInfo, _ctx);
  },

  /**
   * send all the saved notifications of a target service
   * when a call fails its notifications stay saved, and the ones about the other services are still sent
   * example: the students service is called for the changed classes, then for the changed groups; the classes service
   *   is stopped, so the students service can not read the classes: the groups are still done
   * lockedTargetService: the target service, locked by this work (ResyncLocksService.lockForNotifications)
   * returns { status, value: count of the changed objects } or { status, error } (the first failure)
   */
  notifyAll: async (lockedTargetService, targetServiceName, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const failedServicesNames = new Set(); // the target service is not called again now for their changes
    let failure = null;
    let changedCount = 0;

    // the objects that got another id are done before the others: their references need the new id before another
    // notification asks for the previous id, that does not exist anymore
    for (const filter of [{ previousID: { $ne: null } }, { previousID: null }]) {
      const iterator = {};
      for (;;) {
        // 1. the next notifications, 5000 at most
        const rNotifications = await Private.enumAll(config, targetServiceName, filter, iterator, _ctx);
        if (rNotifications.error) {
          return rNotifications;
        }

        if (!rNotifications.value.length) {
          break; // these were all
        }

        const groups = Private.groupByReferenceServices(rNotifications.value);
        for (const notifications of groups) {
          const { referenceServiceName, notificationsIDs } = notifications;
          if (failedServicesNames.has(referenceServiceName)) {
            continue;
          }

          // 2. keep the target service locked; another process has it now: it does the rest of them
          const rLock = await ResyncLocksService.extendLock(lockedTargetService, _ctx);
          if (rLock.error) {
            return rLock;
          }

          // 3. call it: it updates its objects
          const r = await Private.callTargetService(lockedTargetService, targetServiceName, notifications, _ctx);
          if (r.error) {
            console.log(
              `\n${ResyncConstants.ServiceName}: ${targetServiceName} was not updated: ${r.status} ${r.error.message}`
            );
            failure ??= r;
            failedServicesNames.add(referenceServiceName);
            continue;
          }
          changedCount += r.value;

          // 4. these notifications are done; if the process stops before this, the service is only notified once more
          const rDelete = await DbOpsUtils.deleteAll(config, { filter: { id: { $in: notificationsIDs } } }, _ctx);
          if (rDelete.error) {
            return rDelete;
          }
        }
      }
    }

    return failure || { status: 200, value: changedCount };
  },
};

const Public = {
  /**
   * post: save the failed notifications of a target service, in a school (the tenant of _ctx)
   * notifications: [{ referenceServiceName, referenceID, previousID? }]
   * returns { status, value: count } or { status, error }
   */
  post: async (targetServiceName, notifications, _ctx) => {
    // 1. save them; the database removes the ones that are still there after ExpiresIn (a date: the TTL index)
    const config = await Private.getConfig(_ctx);
    const expiresAt = new Date(Date.now() + ResyncConstants.ExpiresIn * 1000);
    const objs = notifications.map((notification) => ({ ...notification, targetServiceName, expiresAt }));
    const r = await DbOpsUtils.postAll(config, objs, _ctx);
    if (r.error) {
      return r;
    }

    // 2. the target service has notifications now; after they were saved (see ResyncLocksService.lockForNotifications)
    const rSet = await ResyncLocksService.setHasNotifications(targetServiceName, _ctx);
    return rSet.error ? rSet : { status: 201, value: r.value.length };
  },

  /**
   * notify a target service of a school (the tenant of _ctx) again, until it has no saved notifications; the queue of
   * the target service calls it (ResyncQueueService)
   * what has failed stays saved, for the next time
   * returns { status, value: true } or { status, error } (the first failure)
   */
  notifyTargetService: async (targetServiceName, _ctx) => {
    for (;;) {
      // 1. lock it: only one work calls it at a time
      // 409: it has none anymore, or another work calls it now, that also does what is saved meanwhile; 404: it never
      // had one, or the school was deleted
      const rLock = await ResyncLocksService.lockForNotifications(targetServiceName, _ctx);
      if ([404, 409].includes(rLock.status)) {
        return { status: 200, value: true };
      }

      if (rLock.error) {
        return rLock;
      }
      const lockedTargetService = rLock.value;

      // 2. send its notifications
      const r = await Private.notifyAll(lockedTargetService, targetServiceName, _ctx);

      // 3. unlock it
      const isDone = !r.error;
      await ResyncLocksService.unlock(lockedTargetService, isDone, _ctx);
      if (!isDone) {
        return r;
      }

      // 4. again, for what was saved meanwhile
      // example: the class math is renamed, then the class art while the students are updated: the work for art found
      // the lock of math
    }
  },
};

module.exports = { ...Public };
