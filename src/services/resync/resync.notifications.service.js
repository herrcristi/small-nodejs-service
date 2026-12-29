/**
 * Resync notifications service: saves the failed notifications, and notifies the target services again
 *
 * example: the class math was renamed; the students service and the schedules service did not get its notification
 * 1. the classes service has the change, it calls the resync service, which saves (post) only the id of the class (the
 *    class may change again, or be deleted, before it is sent) and the service to call:
 *      { id: 'N1', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' }
 *      { id: 'N2', referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' }
 * 2. the resync service goes through them, 5000 at a time (enumAll), and calls the students service, then the schedules
 *    service, with the ids (notifyAll):
 *      resync({ job, referenceServiceName: 'classes', referenceIDs: ['math'] })
 * 3. each of them reads the class from the classes service, as it is now, and updates its own objects
 * 4. the resync service removes each notification after its target service ended the work
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const UsersRest = require('../rest/users.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncJobsService = require('./resync.jobs.service.js');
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
   * enum the saved notifications of a school, ChunkSize at a time
   * filter: { previousID } which ones (see notifyAll)
   * iterator: {} the first time, then the same one each time (DbOpsUtils.enumAll)
   * returns { status, value: [notifications] } or { status, error }
   *   value: the next ones, empty when all of them were given
   */
  enumAll: async (config, filter, iterator, _ctx) => {
    // only between known services: a service can be renamed or removed after its notifications were saved
    const servicesNames = ResyncTargetsService.getServicesNames();

    const areKnown = {
      referenceServiceName: { $in: servicesNames },
      targetServiceName: { $in: servicesNames },
    };

    const enumFilter = {
      filter: { ...areKnown, ...filter },
      projection: { _id: 0, id: 1, referenceServiceName: 1, targetServiceName: 1, referenceID: 1, previousID: 1 },
    };

    const options = {
      chunkSize: ResyncConstants.ChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };

    return await DbOpsUtils.enumAll(config, enumFilter, iterator, _ctx, options);
  },

  /**
   * get the calls for some notifications: one call for each target service and each service that has changes
   * notifications: [{ id, referenceServiceName, targetServiceName, referenceID, previousID? }]
   * returns [{ targetServiceName, referencesInfo, notificationsIDs }]
   *   referencesInfo: { referenceServiceName, referenceIDs, previousIDs } see ResyncTargetsService.resync
   *   notificationsIDs: the notifications that this call is for
   * example: the class math was renamed twice, and the students service did not get both notifications
   *   notifications: [
   *     { id: 'N1', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' },
   *     { id: 'N2', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' },
   *   ]
   *   returns: [
   *     {
   *       targetServiceName: 'students',
   *       referencesInfo: { referenceServiceName: 'classes', referenceIDs: ['math'], previousIDs: [] },
   *       notificationsIDs: ['N1', 'N2'],
   *     },
   *   ]
   */
  getCalls: (notifications) => {
    const servicesNames = ResyncTargetsService.getServicesNames();
    const calls = [];

    // in the order of the services: the changed users are done before the changed students, ...
    for (const referenceServiceName of servicesNames) {
      for (const targetServiceName of servicesNames) {
        // the notifications between these two services
        const callNotifications = notifications.filter((notification) => {
          const isFrom = notification.referenceServiceName === referenceServiceName;
          return isFrom && notification.targetServiceName === targetServiceName;
        });
        if (!callNotifications.length) {
          continue;
        }

        // the ids of the changed objects, each one once
        const referenceIDs = [...new Set(callNotifications.map(({ referenceID }) => referenceID))];

        // the objects that got another id: [{ id: 'new id of jane', previousID: 'old id of jane' }]
        const previousIDs = callNotifications
          .filter(({ previousID }) => previousID)
          .map(({ referenceID, previousID }) => ({ id: referenceID, previousID }));

        calls.push({
          targetServiceName,
          referencesInfo: { referenceServiceName, referenceIDs, previousIDs },
          notificationsIDs: callNotifications.map(({ id }) => id),
        });
      }
    }

    return calls;
  },

  /**
   * notify a target service again of the changed objects of another one, and wait for the end of its work
   * lockedSchool: the school, locked by this resync (ResyncSchoolsService.lock)
   * call: { targetServiceName, referencesInfo } (getCalls)
   * returns { status, value: count of the changed objects } or { status, error }
   */
  notifyTarget: async (lockedSchool, call, _ctx) => {
    const { targetServiceName, referencesInfo } = call;
    const { referenceServiceName, referenceIDs } = referencesInfo;
    console.log(
      `\n${ResyncConstants.ServiceName}: ${targetServiceName} is notified of ${referenceIDs.length} ${referenceServiceName}`
    );

    // the schools: only the users service references them, the others only drop the collections of a deleted school
    const isSchools = referenceServiceName === SchoolsRest.Constants.ServiceName;
    if (isSchools && targetServiceName !== UsersRest.Constants.ServiceName) {
      return await ResyncTargetsService.notifyDeletedSchools(targetServiceName, referenceIDs, _ctx);
    }

    // the job of the work, then the call
    const rJob = await ResyncJobsService.postInternal(targetServiceName, _ctx);
    if (rJob.error) {
      return rJob;
    }

    return await ResyncTargetsService.resync(lockedSchool, rJob.value, referencesInfo, _ctx);
  },
};

const Public = {
  /**
   * post: save the failed notifications of a school (the tenant of _ctx)
   * notifications: [{ referenceServiceName, targetServiceName, referenceID, previousID? }]
   * returns { status, value: count } or { status, error }
   */
  post: async (notifications, _ctx) => {
    // 1. save them; the database removes the ones that are still there after ExpiresIn (a date: the TTL index)
    const config = await Private.getConfig(_ctx);
    const expiresAt = new Date(Date.now() + ResyncConstants.ExpiresIn * 1000);
    const objs = notifications.map((notification) => ({ ...notification, expiresAt }));
    const r = await DbOpsUtils.postAll(config, objs, _ctx);
    if (r.error) {
      return r;
    }

    // 2. the school has notifications now; after they were saved (see ResyncSchoolsService.lockToNotify)
    const rSet = await ResyncSchoolsService.setHasNotifications(_ctx.tenantID, _ctx);
    return rSet.error ? rSet : { status: 201, value: r.value.length };
  },

  /**
   * delete the notifications that are not needed anymore, after a resync of all the references of a school (the tenant
   * of _ctx)
   * targetsNames: the services that the resync has updated
   * startedAt: when the resync started; the ones that were saved after it stay, they can be about newer changes
   * returns { status, value: deleted count } or { status, error }
   */
  deleteAll: async (targetsNames, startedAt, _ctx) => {
    const config = await Private.getConfig(_ctx);

    // the changes of the schools stay: they are saved in the Portal School, and they are for the users of every school
    const filter = {
      targetServiceName: { $in: targetsNames },
      referenceServiceName: { $ne: SchoolsRest.Constants.ServiceName },
      createdTimestamp: { $lt: startedAt },
    };
    return await DbOpsUtils.deleteAll(config, { filter }, _ctx);
  },

  /**
   * notify the target services again, for all the saved notifications of a school (the tenant of _ctx)
   * when a target service fails its notifications stay saved, and the other services are still done
   * lockedSchool: the school, locked by this work (ResyncSchoolsService.lockToNotify)
   * returns { status, value: count of the changed objects } or { status, error } (the first failure)
   */
  notifyAll: async (lockedSchool, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const failedTargets = []; // the names of the services that failed: they are not called again now
    let failure = null; // the first failure (the other services are still done)
    let changedCount = 0;

    // the objects that got another id are done before the others: their references need the new id before another
    // notification asks for the previous id, that does not exist anymore
    for (const filter of [{ previousID: { $ne: null } }, { previousID: null }]) {
      const iterator = {};
      for (;;) {
        // 1. the next notifications, 5000 at most
        const rNotifications = await Private.enumAll(config, filter, iterator, _ctx);
        if (rNotifications.error) {
          return rNotifications;
        }

        if (!rNotifications.value.length) {
          break; // these were all
        }

        for (const call of Private.getCalls(rNotifications.value)) {
          const { targetServiceName, notificationsIDs } = call;
          if (failedTargets.includes(targetServiceName)) {
            continue;
          }

          // 2. keep the school locked; another process has it now: it does the rest of them
          const rLock = await ResyncSchoolsService.extendLock(lockedSchool, _ctx);
          if (rLock.error) {
            return rLock;
          }

          // 3. the target service updates its objects
          const rTarget = await Private.notifyTarget(lockedSchool, call, _ctx);
          if (rTarget.error) {
            console.log(
              `\n${ResyncConstants.ServiceName}: ${targetServiceName} was not updated: ${rTarget.status} ${rTarget.error.message}`
            );
            failure ??= rTarget;
            failedTargets.push(targetServiceName);
            continue;
          }
          changedCount += rTarget.value;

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

module.exports = { ...Public };
