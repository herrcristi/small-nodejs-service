/**
 * Resync notifications service: saves the failed notifications, and notifies the target services again
 *
 * example: the class math was renamed; the students service and the schedules service did not get its notification
 * 1. the classes service has the change, it calls the resync service, which saves (post) only the id of the class (the
 *    class may change again, or be deleted, before it is sent) and the service to call:
 *      { id: 'N1', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' }
 *      { id: 'N2', referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' }
 * 2. the resync service goes through them, 5000 at a time (enumAll), and calls the students service, then the schedules
 *    service, with the ids (notifyAllTargetServices):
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
   * filter: { previousID } which ones (see notifyAllTargetServices)
   * iterator: {} the first time, then the same one each time (DbOpsUtils.enumAll)
   * returns { status, value: [notifications] } or { status, error }
   *   value: the next ones, empty when all of them were given
   */
  enumAll: async (config, filter, iterator, _ctx) => {
    // only between known services: a service can be renamed or removed after its notifications were saved
    const servicesNames = ResyncTargetsService.getServicesNames();

    const areKnownServices = {
      referenceServiceName: { $in: servicesNames },
      targetServiceName: { $in: servicesNames },
    };

    const enumFilter = {
      filter: { ...areKnownServices, ...filter },
      projection: { _id: 0, id: 1, referenceServiceName: 1, targetServiceName: 1, referenceID: 1, previousID: 1 },
    };

    const options = {
      chunkSize: ResyncConstants.ChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };

    return await DbOpsUtils.enumAll(config, enumFilter, iterator, _ctx, options);
  },

  /**
   * group some notifications by their services: the target service is called once for all the notifications of a group
   * notifications: [{ id, referenceServiceName, targetServiceName, referenceID, previousID? }]
   * returns [{ referenceServiceName, targetServiceName, referenceIDs, previousIDs, notificationsIDs }]
   *   referenceIDs: the changed objects, each one once
   *   previousIDs: the ones that got another id: [{ id: 'new id of jane', previousID: 'old id of jane' }]
   *   notificationsIDs: the notifications of the group
   * example: the class math was renamed twice, and the students service did not get both notifications
   *   notifications: [
   *     { id: 'N1', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' },
   *     { id: 'N2', referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' },
   *   ]
   *   returns: [
   *     {
   *       referenceServiceName: 'classes',
   *       targetServiceName: 'students',
   *       referenceIDs: ['math'],
   *       previousIDs: [],
   *       notificationsIDs: ['N1', 'N2'],
   *     },
   *   ]
   */
  groupNotificationsByServices: (notifications) => {
    // 1. the groups, by the names of their services
    // example: { 'classes students': { referenceIDs: Set('math'), ... }, 'classes schedules': { ... } }
    const groups = {};
    for (const { id, referenceServiceName, targetServiceName, referenceID, previousID } of notifications) {
      const group = (groups[`${referenceServiceName} ${targetServiceName}`] ??= {
        referenceServiceName,
        targetServiceName,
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

    // 2. in the order of the services: the changed users are done before the changed students, ...
    const servicesNames = ResyncTargetsService.getServicesNames();
    const getOrder = (serviceName) => servicesNames.indexOf(serviceName);
    const sortedGroups = Object.values(groups).sort((a, b) => {
      const order = getOrder(a.referenceServiceName) - getOrder(b.referenceServiceName);
      return order || getOrder(a.targetServiceName) - getOrder(b.targetServiceName);
    });

    return sortedGroups.map((group) => ({ ...group, referenceIDs: [...group.referenceIDs] }));
  },

  /**
   * notify a target service again of the changed objects of another one, and wait for the end of its work
   * lockedSchool: the school, locked by this work (ResyncSchoolsService.lockSchoolForNotifications)
   * notifications: { referenceServiceName, targetServiceName, referenceIDs, previousIDs } the ones between these two
   *   services (groupNotificationsByServices)
   * returns { status, value: count of the changed objects } or { status, error }
   */
  notifyTargetService: async (lockedSchool, notifications, _ctx) => {
    const { referenceServiceName, targetServiceName, referenceIDs, previousIDs } = notifications;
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
    return await ResyncTargetsService.resyncTargetService(lockedSchool, rJob.value, referencesInfo, _ctx);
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

    // 2. the school has notifications now; after they were saved (see ResyncSchoolsService.lockSchoolForNotifications)
    const rSet = await ResyncSchoolsService.setSchoolHasNotifications(_ctx.tenantID, _ctx);
    return rSet.error ? rSet : { status: 201, value: r.value.length };
  },

  /**
   * delete the notifications that are not needed anymore, after a resync of all the references of a school (the tenant
   * of _ctx)
   * targetServicesNames: the services that the resync has updated
   * startedAt: when the resync started; the ones that were saved after it stay, they can be about newer changes
   * returns { status, value: deleted count } or { status, error }
   */
  deleteAll: async (targetServicesNames, startedAt, _ctx) => {
    const config = await Private.getConfig(_ctx);

    // the changes of the schools stay: they are saved in the Portal School, and they are for the users of every school
    const filter = {
      targetServiceName: { $in: targetServicesNames },
      referenceServiceName: { $ne: SchoolsRest.Constants.ServiceName },
      createdTimestamp: { $lt: startedAt },
    };
    return await DbOpsUtils.deleteAll(config, { filter }, _ctx);
  },

  /**
   * notify the target services again, for all the saved notifications of a school (the tenant of _ctx)
   * when a target service fails its notifications stay saved, and the other services are still done
   * lockedSchool: the school, locked by this work (ResyncSchoolsService.lockSchoolForNotifications)
   * returns { status, value: count of the changed objects } or { status, error } (the first failure)
   */
  notifyAllTargetServices: async (lockedSchool, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const failedTargetServicesNames = new Set(); // they are not called again now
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

        const notificationsByServices = Private.groupNotificationsByServices(rNotifications.value);
        for (const notifications of notificationsByServices) {
          const { targetServiceName, notificationsIDs } = notifications;
          if (failedTargetServicesNames.has(targetServiceName)) {
            continue;
          }

          // 2. keep the school locked; another process has it now: it does the rest of them
          const rLock = await ResyncSchoolsService.extendSchoolLock(lockedSchool, _ctx);
          if (rLock.error) {
            return rLock;
          }

          // 3. the target service updates its objects
          const rTarget = await Private.notifyTargetService(lockedSchool, notifications, _ctx);
          if (rTarget.error) {
            console.log(
              `\n${ResyncConstants.ServiceName}: ${targetServiceName} was not updated: ${rTarget.status} ${rTarget.error.message}`
            );
            failure ??= rTarget;
            failedTargetServicesNames.add(targetServiceName);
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
