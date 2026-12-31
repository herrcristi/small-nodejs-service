/**
 * Resync locks service: which target services of a school have saved notifications, and which process calls them
 *
 * each target service of a school has its own record and its own lock, so it is called, it fails, and it is tried again
 * without the others
 * example: the students service of school1: {
 *   id: 'school1_students',
 *   schoolID: 'school1',
 *   targetServiceName: 'students',
 *   hasNotifications: true,
 *   lock: { id: 'L1', work: 'notify', expiresAt: '2026-12-28T10:05:00.000Z' },
 * }
 * - hasNotifications: it has saved notifications (ResyncNotificationsService)
 * - lock: the work in progress (null: none), one of ResyncConstants.Work
 *
 * the resync service can have several processes (pods), and only one of them calls a target service of a school at a
 * time
 * example: two processes see that the students service of school1 has saved notifications
 * 1. both try to lock it (lockForNotifications); the database lets only one of them write the lock, the other one gets
 *    409
 * 2. the first process extends the lock at each step of its work (extendLock): the lock expires after Lock.Time, so
 *    when the process stops in the middle another process can lock it later
 * 3. the first process unlocks it at the end (unlock)
 *
 * the records are in the global collection, together with the ones of the schools (ResyncSchoolsService)
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');
const ResyncSchoolsService = require('./resync.schools.service.js');

const Private = {
  // the fields of a record that are read
  Projection: { _id: 0, id: 1, schoolID: 1, targetServiceName: 1, lock: 1 },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS }
   */
  getConfig: async (_ctx) => {
    return {
      serviceName: ResyncConstants.DB.GlobalName,
      collection: await ResyncDatabase.globalCollection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
  },

  /**
   * the id of the record of a target service of a school (the tenant of _ctx)
   * example: 'students' -> 'school1_students'
   */
  getID: (targetServiceName, _ctx) => `${_ctx.tenantID}_${targetServiceName}`,

  /**
   * get the record of a target service of a school (the tenant of _ctx)
   * returns { status, value: { id, schoolID, targetServiceName, lock } } or { status, error }
   */
  getOne: async (targetServiceName, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const id = Private.getID(targetServiceName, _ctx);
    return await DbOpsUtils.getOne(config, id, Private.Projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
  },

  /**
   * post the record of a target service of a school (the tenant of _ctx)
   * returns { status, value } or { status, error }
   */
  post: async (targetServiceName, _ctx) => {
    // 1. the record of the school, a new school may have none yet: when the school is deleted all its records are found
    // by this one
    const rSchool = await ResyncSchoolsService.postSchoolResync(_ctx.tenantID, _ctx);
    if (rSchool.error) {
      return rSchool;
    }

    // 2. the record of the target service
    const config = await Private.getConfig(_ctx);
    const objInfo = {
      id: Private.getID(targetServiceName, _ctx),
      schoolID: _ctx.tenantID,
      targetServiceName,
      hasNotifications: false,
      lock: null,
    };
    const r = await DbOpsUtils.post(config, objInfo, _ctx);

    // another process posted it at the same time: it is not an error
    return r.status === 409 ? { status: 200, value: false } : r;
  },

  /**
   * change the record of a target service of a school (the tenant of _ctx); without a record it gets one before
   * objInfo: { hasNotifications?, lock?: { id, work, expiresAt } }
   * options: { filter? } only when the record matches it
   * returns { status, value } or { status, error }: 409 when it does not match the filter
   */
  put: async (targetServiceName, objInfo, options, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const id = Private.getID(targetServiceName, _ctx);

    const r = await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, options);
    if (r.status !== 404) {
      return r;
    }

    const rPost = await Private.post(targetServiceName, _ctx);
    return rPost.error ? rPost : await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, options);
  },

  /**
   * when a lock that is written now expires
   */
  getExpiresAt: () => new Date(Date.now() + ResyncConstants.Lock.Time).toISOString(),
};

const Public = {
  /**
   * the target services of all the schools that have saved notifications, and that no process works on
   * returns { status, value: [{ schoolID, targetServiceName }] } or { status, error }
   */
  getAllWithNotifications: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const now = new Date().toISOString();
    const filter = {
      filter: {
        targetServiceName: { $ne: null }, // not the records of the schools
        // a lock that has expired: a process has stopped in the middle, and what it did not do is still saved
        $or: [{ lock: null, hasNotifications: true }, { 'lock.expiresAt': { $lt: now } }],
      },
      projection: { _id: 0, schoolID: 1, targetServiceName: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * set that a target service of a school (the tenant of _ctx) has saved notifications; called after they were saved
   * returns { status, value } or { status, error }
   */
  setHasNotifications: async (targetServiceName, _ctx) => {
    return await Private.put(targetServiceName, { hasNotifications: true }, {}, _ctx);
  },

  /**
   * lock a target service of a school (the tenant of _ctx) for its saved notifications: no other work calls it until it
   * is unlocked, or until the lock expires
   * hasNotifications is false from now on, before they are read: when another one is saved meanwhile it is true again,
   * and that one is sent the next time
   * returns { status, value: lockedTargetService } or { status, error }: 409 when it is locked, or it has none (another
   *   process may have just sent them), 404 without a record
   *   lockedTargetService: { id, lockID } for extendLock and unlock
   */
  lockForNotifications: async (targetServiceName, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const id = Private.getID(targetServiceName, _ctx);
    const lockID = CommonUtils.uuidc();
    const now = new Date().toISOString();

    const objInfo = {
      hasNotifications: false,
      lock: {
        id: lockID,
        work: ResyncConstants.Work.Notify,
        expiresAt: Private.getExpiresAt(),
      },
    };
    const options = {
      filter: { $or: [{ lock: null, hasNotifications: true }, { 'lock.expiresAt': { $lt: now } }] },
    };
    const r = await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, options);
    return r.error ? r : { status: 200, value: { id, lockID } };
  },

  /**
   * lock a target service of a school (the tenant of _ctx) for the resync of all its references
   * when its notifications are sent now, it waits for their end
   * returns as lockForNotifications: 409 when another process does its resync
   */
  lockForResync: async (targetServiceName, _ctx) => {
    const id = Private.getID(targetServiceName, _ctx);
    const lockID = CommonUtils.uuidc();

    for (;;) {
      // 1. lock it, when no other work has it
      const now = new Date().toISOString();
      const objInfo = {
        lock: {
          id: lockID,
          work: ResyncConstants.Work.Resync,
          expiresAt: Private.getExpiresAt(),
        },
      };
      const options = {
        filter: { $or: [{ lock: null }, { 'lock.expiresAt': { $lt: now } }] },
      };

      const r = await Private.put(targetServiceName, objInfo, options, _ctx);
      if (!r.error) {
        return { status: 200, value: { id, lockID } };
      }

      if (r.status !== 409) {
        return r;
      }

      // 2. which work has it
      const rRecord = await Private.getOne(targetServiceName, _ctx);
      if (rRecord.error) {
        return rRecord;
      }

      if (rRecord.value.lock?.work === ResyncConstants.Work.Resync) {
        return r;
      }

      // 3. its notifications: try again
      await CommonUtils.sleep(ResyncConstants.Lock.RetryInterval);
    }
  },

  /**
   * extend the lock of a target service, at each step of the work
   * lockedTargetService: the value of lockForNotifications or lockForResync
   * returns { status, value: true } when the work goes on, or { status, error } when it must stop
   *   409: the lock has expired (the last step was too slow) and another process calls the target service now
   *   404: the school was deleted
   */
  extendLock: async (lockedTargetService, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const { id, lockID } = lockedTargetService;

    const objInfo = { 'lock.expiresAt': Private.getExpiresAt() };
    const options = { filter: { 'lock.id': lockID } }; // only if it is still the same lock

    const r = await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, options);
    if ([404, 409].includes(r.status)) {
      console.log(`\n${ResyncConstants.ServiceName}: the work on ${id} stops: ${r.error.message}`);
      return r;
    }

    // also after a failure of the database: the lock is still valid for a few minutes, the next step extends it
    return { status: 200, value: true };
  },

  /**
   * unlock a target service at the end of the work
   * lockedTargetService: the value of lockForNotifications or lockForResync
   * isDone: false when the work has failed: what was saved for it is still there, and it is done later
   * returns { status, value } or { status, error }: 409 or 404 when it is not locked by this work anymore
   */
  unlock: async (lockedTargetService, isDone, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const { id, lockID } = lockedTargetService;

    // when it is done hasNotifications does not change: it is true when another one was saved meanwhile
    const objInfo = isDone ? { lock: null } : { lock: null, hasNotifications: true };
    const options = { filter: { 'lock.id': lockID } }; // only if it is still the same lock
    return await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, options);
  },
};

module.exports = { ...Public };
