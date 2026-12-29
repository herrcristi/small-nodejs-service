/**
 * Resync schools service: when each school is resynced, and by which process of the resync service
 *
 * the record of a school: {
 *   id: 'school1',
 *   hasNotifications: true,
 *   lastResyncTimestamp: '2026-12-28T10:00:00.000Z',
 *   failedTargets: ['schedules'],
 *   lock: { id: 'L1', expiresAt: '2026-12-28T10:05:00.000Z' },
 * }
 * - hasNotifications: it has saved notifications; they are sent every minute, until all of them are done
 * - lastResyncTimestamp: the last resync of all its references, the next one is ResyncDelay after it; null: an admin
 *   asked for one, and it is not done yet
 * - failedTargets: the services that failed in the resync that is not done yet (null: none); only they are called again,
 *   every minute, until they succeed
 * - lock: the work in progress (null: none)
 *
 * the resync service can have several processes (pods), and only one of them works on a school at a time
 * example: two processes see that the time of school1 has come
 * 1. both try to lock school1 (lockToResync); the database lets only one of them write the lock, the other one gets 409
 * 2. the first process extends the lock at each step of its work (extendLock): the lock expires after LockTime, so when
 *    the process stops in the middle another process can lock school1 later
 * 3. the first process unlocks school1 at the end, with the result of its work (unlock)
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');

const Private = {
  // the fields of a record that are read
  Projection: { _id: 0, id: 1, failedTargets: 1 },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS }
   */
  getConfig: async (_ctx) => {
    return {
      serviceName: ResyncConstants.GlobalName,
      collection: await ResyncDatabase.globalCollection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
  },

  /**
   * a time, as it is saved: now, with a delay (in ms), or before now with a negative one
   * example: at 10:00: 60000 -> '2026-12-28T10:01:00.000Z', -60000 -> '2026-12-28T09:59:00.000Z'
   */
  getTimestamp: (delay = 0) => new Date(Date.now() + delay).toISOString(),

  /**
   * the filter of the schools that no process works on: without a lock, or with a lock that has expired (the process
   * stopped in the middle)
   */
  getFreeFilter: () => ({ $or: [{ lock: null }, { 'lock.expiresAt': { $lt: new Date().toISOString() } }] }),

  /**
   * the filter of the schools with saved notifications, that no process works on
   * hasNotifications is already false when a process stopped in the middle (see lockToNotify): the expired lock tells
   * it
   */
  getNotifyFilter: () => ({
    $or: [{ lock: null, hasNotifications: true }, { 'lock.expiresAt': { $lt: new Date().toISOString() } }],
  }),

  /**
   * the filter of the schools whose references are to be resynced now, that no process works on: the last resync was
   * ResyncDelay ago, or one is not done yet
   */
  getResyncFilter: () => {
    const lastTimestamp = Private.getTimestamp(-ResyncConstants.ResyncDelay);
    const isTime = { $or: [{ lastResyncTimestamp: null }, { lastResyncTimestamp: { $lte: lastTimestamp } }] };
    return { $and: [Private.getFreeFilter(), isTime] };
  },

  /**
   * lock a school, only when it matches the filter
   * objInfo: other fields that are set with the lock
   * returns { status, value: { id, lockID, failedTargets } } or { status, error }: 409 when it does not match the
   *   filter, 404 without a record
   */
  lockSchool: async (schoolID, filter, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const lockID = CommonUtils.uuidc();
    const lock = { id: lockID, expiresAt: Private.getTimestamp(ResyncConstants.LockTime) };

    const r = await DbOpsUtils.put(config, schoolID, { ...objInfo, lock }, Private.Projection, _ctx, { filter });
    if (r.error) {
      return r;
    }

    return { status: 200, value: { id: schoolID, lockID, failedTargets: r.value.failedTargets || null } };
  },
};

const Public = {
  /**
   * the schools with saved notifications
   * returns { status, value: [{ id, failedTargets }] } or { status, error }
   */
  getAllToNotify: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = { filter: Private.getNotifyFilter(), projection: Private.Projection };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the schools whose references are to be resynced now, the oldest first
   * returns { status, value: [{ id, failedTargets }] } or { status, error }
   */
  getAllToResync: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: Private.getResyncFilter(),
      projection: Private.Projection,
      sort: { lastResyncTimestamp: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the ids of all the schools that have a record
   * returns { status, value: [ids] } or { status, error }
   */
  getAllIDs: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.getAll(config, { filter: {}, projection: { _id: 0, id: 1 } }, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    return r.error ? r : { status: 200, value: r.value.map((school) => school.id) };
  },

  /**
   * post the record of a school that has none
   * returns { status, value } or { status, error }
   */
  postResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = {
      id: schoolID,
      hasNotifications: true, // some may have been saved before this record
      // a random time of the last 7 days: its first resync is in the next 7 days, and not all the schools are resynced
      // at once
      lastResyncTimestamp: Private.getTimestamp(-Math.random() * ResyncConstants.ResyncDelay),
      failedTargets: null,
      lock: null,
    };
    const r = await DbOpsUtils.post(config, objInfo, _ctx);

    // another process posted it at the same time: it is not an error
    return r.status === 409 ? { status: 200, value: false } : r;
  },

  /**
   * delete the record of a school that was deleted; a school without a record is not an error
   * returns { status, value } or { status, error }
   */
  delete: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.delete(config, schoolID, { _id: 0, id: 1 }, _ctx);
    return r.status === 404 ? { status: 200, value: false } : r;
  },

  /**
   * set that a school has saved notifications; called after they were saved
   * returns { status, value } or { status, error }
   */
  setHasNotifications: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.put(config, schoolID, { hasNotifications: true }, Private.Projection, _ctx);

    // a new school has no record yet: it gets one, with hasNotifications
    return r.status === 404 ? await Public.postResync(schoolID, _ctx) : r;
  },

  /**
   * lock a school for a resync that an admin asked for: no other process works on it until it is unlocked, or until the
   * lock expires
   * lastResyncTimestamp is null until it is done: when it fails, or when this process stops in the middle, the regular
   * resync does it again
   * returns { status, value: lockedSchool } or { status, error }: 409 when it is locked, 404 without a record
   *   lockedSchool: { id, lockID, failedTargets } for extendLock and unlock
   */
  lock: async (schoolID, _ctx) => {
    const objInfo = { lastResyncTimestamp: null, failedTargets: null };
    return await Private.lockSchool(schoolID, Private.getFreeFilter(), objInfo, _ctx);
  },

  /**
   * lock a school to send its saved notifications; 409 also when it has none (another process may have just sent them)
   * hasNotifications is false from now on, before they are read: when another one is saved meanwhile it is true again,
   * and the next minute that one is sent
   * returns as lock
   */
  lockToNotify: async (schoolID, _ctx) => {
    return await Private.lockSchool(schoolID, Private.getNotifyFilter(), { hasNotifications: false }, _ctx);
  },

  /**
   * lock a school for its regular resync; 409 also when its time has not come (another process may have just done it)
   * returns as lock
   */
  lockToResync: async (schoolID, _ctx) => {
    return await Private.lockSchool(schoolID, Private.getResyncFilter(), {}, _ctx);
  },

  /**
   * extend the lock of a school, at each step of the work
   * lockedSchool: the value of lock
   * returns { status, value: true } when the work goes on, or { status, error } when it must stop
   *   409: the lock has expired (the last step was too slow) and another process has the school now
   *   404: the school was deleted
   */
  extendLock: async (lockedSchool, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = { 'lock.expiresAt': Private.getTimestamp(ResyncConstants.LockTime) };
    const options = { filter: { 'lock.id': lockedSchool.lockID } }; // only if it is still the same lock
    const r = await DbOpsUtils.put(config, lockedSchool.id, objInfo, Private.Projection, _ctx, options);
    if ([404, 409].includes(r.status)) {
      console.log(`\n${ResyncConstants.ServiceName}: the resync of ${lockedSchool.id} stops: ${r.error.message}`);
      return r;
    }

    // also after a failure of the database: the lock is still valid for a few minutes, the next step extends it
    return { status: 200, value: true };
  },

  /**
   * unlock a school at the end of the work
   * lockedSchool: the value of lock
   * result: { hasNotifications?, lastResyncTimestamp?, failedTargets? } what is not given does not change
   *   hasNotifications: true when some notifications could not be sent
   *   lastResyncTimestamp, failedTargets: see ResyncAllService.resyncAll
   * returns { status, value } or { status, error }: 409 or 404 when the school is not locked by this work anymore
   */
  unlock: async (lockedSchool, result, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const options = { filter: { 'lock.id': lockedSchool.lockID } }; // only if it is still the same lock
    return await DbOpsUtils.put(config, lockedSchool.id, { ...result, lock: null }, Private.Projection, _ctx, options);
  },
};

module.exports = { ...Public };
