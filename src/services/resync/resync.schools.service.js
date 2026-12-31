/**
 * Resync schools service: what the resync service has to do for each school, and which of its processes does it
 *
 * the record of a school: {
 *   id: 'school1',
 *   hasNotifications: true,
 *   waitingResyncTimestamp: '2026-12-28T10:01:00.000Z',
 *   lastResyncTimestamp: '2026-12-28T10:00:00.000Z',
 *   lock: { id: 'L1', expiresAt: '2026-12-28T10:05:00.000Z' },
 * }
 * - hasNotifications: it has saved notifications (ResyncNotificationsService)
 * - waitingResyncTimestamp: it has a saved resync of all its references (ResyncAllService), and since when (null: none)
 * - lastResyncTimestamp: the last resync of all its references, the next regular one is ResyncDelay after it
 * - lock: the work in progress (null: none)
 *
 * the resync service can have several processes (pods), and only one of them works on a school at a time
 * example: two processes see that school1 has a saved resync
 * 1. both try to lock school1 (lockSchoolForResync); the database lets only one of them write the lock, the other one
 *    gets 409
 * 2. the first process extends the lock at each step of its work (extendSchoolLock): the lock expires after LockTime,
 *    so when the process stops in the middle another process can lock school1 later
 * 3. the first process unlocks school1 at the end, with the result of its work (unlockSchool)
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');

const Private = {
  // the fields of a record that are read
  Projection: { _id: 0, id: 1, waitingResyncTimestamp: 1, lastResyncTimestamp: 1 },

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
   * lock a school, only when its record matches the filter
   * objInfo: other fields that are set with the lock
   * returns { status, value: { id, lockID } } or { status, error }: 409 when it does not match the filter, 404 without
   *   a record
   */
  lockSchoolWithFilter: async (schoolID, filter, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const lockID = CommonUtils.uuidc();
    const lock = { id: lockID, expiresAt: Private.getTimestamp(ResyncConstants.LockTime) };

    const r = await DbOpsUtils.put(config, schoolID, { ...objInfo, lock }, Private.Projection, _ctx, { filter });
    if (r.error) {
      return r;
    }

    return { status: 200, value: { id: schoolID, lockID } };
  },
};

const Public = {
  /**
   * the schools with saved notifications, that no process works on
   * returns { status, value: [{ id }] } or { status, error }
   */
  getAllSchoolsWithNotifications: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: { lock: null, hasNotifications: true },
      projection: Private.Projection,
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the schools whose last resync was ResyncDelay ago and that have no saved one, the oldest first
   * returns { status, value: [{ id, lastResyncTimestamp }] } or { status, error }
   */
  getAllSchoolsToResync: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: {
        lock: null,
        waitingResyncTimestamp: null,
        lastResyncTimestamp: { $lte: Private.getTimestamp(-ResyncConstants.ResyncDelay) },
      },
      projection: Private.Projection,
      sort: { lastResyncTimestamp: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the next school with a saved resync that no process works on: the one that waits the longest
   * a school whose lock has expired is before them: a process has stopped in the middle of its work, and nothing else
   * is done for the school until then
   * triedSchoolsIDs: the schools that are not taken again
   * returns { status, value: { id }, or null when there is none } or { status, error }
   */
  getNextSchoolWaitingForResync: async (triedSchoolsIDs, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const now = Private.getTimestamp();
    const filter = {
      filter: {
        id: { $nin: triedSchoolsIDs },
        $or: [{ lock: null, waitingResyncTimestamp: { $ne: null } }, { 'lock.expiresAt': { $lt: now } }],
      },
      projection: Private.Projection,
      sort: { 'lock.expiresAt': -1, waitingResyncTimestamp: 1 }, // without a lock: the last ones
      limit: 1,
    };
    const r = await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
    return r.error ? r : { status: 200, value: r.value[0] || null };
  },

  /**
   * the ids of all the schools that have a record
   * returns { status, value: [ids] } or { status, error }
   */
  getAllSchoolsIDs: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.getAll(
      config,
      {
        filter: {},
        projection: { _id: 0, id: 1 },
      },
      _ctx,
      {
        readPreference: DbOpsUtils.Constants.ReadPrimary,
      }
    );
    return r.error ? r : { status: 200, value: r.value.map((school) => school.id) };
  },

  /**
   * post the record of a school that has none
   * returns { status, value } or { status, error }
   */
  postSchoolResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = {
      id: schoolID,
      hasNotifications: true, // some may have been saved before this record
      waitingResyncTimestamp: null,
      // a random time of the last 7 days: its first resync is in the next 7 days, and not all the schools are resynced
      // at once
      lastResyncTimestamp: Private.getTimestamp(-Math.random() * ResyncConstants.ResyncDelay),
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
  deleteSchoolResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.delete(config, schoolID, { _id: 0, id: 1 }, _ctx);
    return r.status === 404 ? { status: 200, value: false } : r;
  },

  /**
   * set that a school has saved notifications; called after they were saved
   * returns { status, value } or { status, error }
   */
  setSchoolHasNotifications: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.put(config, schoolID, { hasNotifications: true }, Private.Projection, _ctx);

    // a new school has no record yet: it gets one, with hasNotifications
    return r.status === 404 ? await Public.postSchoolResync(schoolID, _ctx) : r;
  },

  /**
   * set that a school has a saved resync of all its references; called after it was saved
   * returns { status, value } or { status, error }
   */
  setSchoolWaitsForResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = { waitingResyncTimestamp: Private.getTimestamp() };
    const r = await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx);
    if (r.status !== 404) {
      return r;
    }

    // a new school has no record yet
    const rPost = await Public.postSchoolResync(schoolID, _ctx);
    return rPost.error ? rPost : await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx);
  },

  /**
   * set that the regular resync of a school is done from now on, the next one is ResyncDelay later; called before it is
   * saved, so only one process saves it
   * returns { status, value } or { status, error }: 409 when another process has just done this, 404 without a record
   */
  startSchoolRegularResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = { lastResyncTimestamp: { $lte: Private.getTimestamp(-ResyncConstants.ResyncDelay) } };
    const objInfo = { lastResyncTimestamp: Private.getTimestamp() };
    return await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx, { filter });
  },

  /**
   * undo startSchoolRegularResync, when the resync could not be saved: its time has come again
   * lastResyncTimestamp: the one before
   * returns { status, value } or { status, error }
   */
  undoSchoolRegularResync: async (schoolID, lastResyncTimestamp, _ctx) => {
    const config = await Private.getConfig(_ctx);
    return await DbOpsUtils.put(config, schoolID, { lastResyncTimestamp }, Private.Projection, _ctx);
  },

  /**
   * lock a school for its saved notifications: no other process works on it until it is unlocked, or until the lock
   * expires
   * hasNotifications is false from now on, before they are read: when another one is saved meanwhile it is true again,
   * and that one is sent the next time
   * returns { status, value: lockedSchool } or { status, error }: 409 when it is locked, or it has none (another
   *   process may have just sent them), 404 without a record
   *   lockedSchool: { id, lockID } for extendSchoolLock and unlockSchool
   */
  lockSchoolForNotifications: async (schoolID, _ctx) => {
    const filter = { lock: null, hasNotifications: true };
    return await Private.lockSchoolWithFilter(schoolID, filter, { hasNotifications: false }, _ctx);
  },

  /**
   * lock a school for everything that is saved: the resync of all its references, and its notifications
   * also when the lock of another process has expired: it has stopped in the middle, and what it did not do is still
   * saved
   * returns as lockSchoolForNotifications; 409 when it is locked, or it has nothing saved
   */
  lockSchoolForResync: async (schoolID, _ctx) => {
    const now = Private.getTimestamp();
    const filter = {
      $or: [
        { lock: null, waitingResyncTimestamp: { $ne: null } },
        { lock: null, hasNotifications: true },
        { 'lock.expiresAt': { $lt: now } },
      ],
    };
    const objInfo = { hasNotifications: false, waitingResyncTimestamp: null };
    return await Private.lockSchoolWithFilter(schoolID, filter, objInfo, _ctx);
  },

  /**
   * if a school has a saved resync that no work has taken yet (lockSchoolForResync)
   * returns { status, value: true or false } or { status, error }
   */
  isSchoolWaitingForResync: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.getOne(config, schoolID, Private.Projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    return r.error ? r : { status: 200, value: Boolean(r.value.waitingResyncTimestamp) };
  },

  /**
   * extend the lock of a school, at each step of the work
   * lockedSchool: the value of lockSchoolForResync or lockSchoolForNotifications
   * returns { status, value: true } when the work goes on, or { status, error } when it must stop
   *   409: the lock has expired (the last step was too slow) and another process has the school now
   *   404: the school was deleted
   */
  extendSchoolLock: async (lockedSchool, _ctx) => {
    const config = await Private.getConfig(_ctx);

    const objInfo = { 'lock.expiresAt': Private.getTimestamp(ResyncConstants.LockTime) };
    const options = {
      filter: { 'lock.id': lockedSchool.lockID },
    }; // only if it is still the same lock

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
   * lockedSchool: the value of lockSchoolForResync or lockSchoolForNotifications
   * objInfo: { hasNotifications?, waitingResyncTimestamp?, lastResyncTimestamp? } what changes in its record
   * returns { status, value } or { status, error }: 409 or 404 when the school is not locked by this work anymore
   */
  unlockSchool: async (lockedSchool, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const options = { filter: { 'lock.id': lockedSchool.lockID } }; // only if it is still the same lock
    return await DbOpsUtils.put(config, lockedSchool.id, { ...objInfo, lock: null }, Private.Projection, _ctx, options);
  },
};

module.exports = { ...Public };
