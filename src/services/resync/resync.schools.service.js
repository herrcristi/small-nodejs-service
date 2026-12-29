/**
 * Resync schools service: what the resync service has to do for each school, and which of its processes does it
 *
 * the record of a school: {
 *   id: 'school1',
 *   hasNotifications: true,
 *   lastResyncTimestamp: '2026-12-28T10:00:00.000Z',
 *   failedTargetServicesNames: ['schedules'],
 *   lock: { id: 'L1', expiresAt: '2026-12-28T10:05:00.000Z' },
 * }
 * - hasNotifications: it has saved notifications
 * - lastResyncTimestamp: the last resync of all its references, the next one is ResyncDelay after it
 * - failedTargetServicesNames: the services that failed in the regular resync that is not done yet (null: none); only
 *   they are called again
 * - lock: the work in progress (null: none)
 *
 * the resync service can have several processes (pods), and only one of them works on a school at a time
 * example: two processes see that the time of school1 has come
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
  Projection: { _id: 0, id: 1, failedTargetServicesNames: 1 },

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
   * returns { status, value: { id, lockID, failedTargetServicesNames } } or { status, error }: 409 when it does not
   *   match the filter, 404 without a record
   */
  lockSchoolWithFilter: async (schoolID, filter, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const lockID = CommonUtils.uuidc();
    const lock = { id: lockID, expiresAt: Private.getTimestamp(ResyncConstants.LockTime) };

    const r = await DbOpsUtils.put(config, schoolID, { ...objInfo, lock }, Private.Projection, _ctx, { filter });
    if (r.error) {
      return r;
    }

    const failedTargetServicesNames = r.value.failedTargetServicesNames || null;
    return { status: 200, value: { id: schoolID, lockID, failedTargetServicesNames } };
  },
};

const Public = {
  /**
   * the schools with saved notifications, that no process works on
   * returns { status, value: [{ id }] } or { status, error }
   */
  getAllSchoolsWithNotifications: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const now = Private.getTimestamp();
    const filter = {
      // an expired lock: a process stopped in the middle, when hasNotifications was already false
      // (lockSchoolForNotifications)
      filter: {
        $or: [{ lock: null, hasNotifications: true }, { 'lock.expiresAt': { $lt: now } }],
      },
      projection: Private.Projection,
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the schools whose last resync was ResyncDelay ago, that no process works on, the oldest first
   * returns { status, value: [{ id }] } or { status, error }
   */
  getAllSchoolsToResync: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const now = Private.getTimestamp();
    const filter = {
      filter: {
        $or: [{ lock: null }, { 'lock.expiresAt': { $lt: now } }],
        lastResyncTimestamp: { $lte: Private.getTimestamp(-ResyncConstants.ResyncDelay) },
      },
      projection: Private.Projection,
      sort: { lastResyncTimestamp: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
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
      // a random time of the last 7 days: its first resync is in the next 7 days, and not all the schools are resynced
      // at once
      lastResyncTimestamp: Private.getTimestamp(-Math.random() * ResyncConstants.ResyncDelay),
      failedTargetServicesNames: null,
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
   * lock a school for a work: no other process works on it until it is unlocked, or until the lock expires
   * returns { status, value: lockedSchool } or { status, error }: 409 when it is locked, 404 without a record
   *   lockedSchool: { id, lockID, failedTargetServicesNames } for extendSchoolLock and unlockSchool
   */
  lockSchool: async (schoolID, _ctx) => {
    const now = Private.getTimestamp();
    const filter = {
      $or: [{ lock: null }, { 'lock.expiresAt': { $lt: now } }],
    };
    return await Private.lockSchoolWithFilter(schoolID, filter, {}, _ctx);
  },

  /**
   * lock a school to send its saved notifications; 409 also when it has none (another process may have just sent them)
   * hasNotifications is false from now on, before they are read: when another one is saved meanwhile it is true again,
   * and that one is sent the next time
   * returns as lockSchool
   */
  lockSchoolForNotifications: async (schoolID, _ctx) => {
    const now = Private.getTimestamp();
    const filter = {
      $or: [{ lock: null, hasNotifications: true }, { 'lock.expiresAt': { $lt: now } }],
    };
    return await Private.lockSchoolWithFilter(schoolID, filter, { hasNotifications: false }, _ctx);
  },

  /**
   * lock a school for its regular resync; 409 also when its time has not come (another process may have just done it)
   * returns as lockSchool
   */
  lockSchoolForResync: async (schoolID, _ctx) => {
    const now = Private.getTimestamp();
    const filter = {
      $or: [{ lock: null }, { 'lock.expiresAt': { $lt: now } }],
      lastResyncTimestamp: { $lte: Private.getTimestamp(-ResyncConstants.ResyncDelay) },
    };
    return await Private.lockSchoolWithFilter(schoolID, filter, {}, _ctx);
  },

  /**
   * extend the lock of a school, at each step of the work
   * lockedSchool: the value of lockSchool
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
   * lockedSchool: the value of lockSchool
   * objInfo: { hasNotifications?, lastResyncTimestamp?, failedTargetServicesNames? } what changes in its record
   * returns { status, value } or { status, error }: 409 or 404 when the school is not locked by this work anymore
   */
  unlockSchool: async (lockedSchool, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const options = { filter: { 'lock.id': lockedSchool.lockID } }; // only if it is still the same lock
    return await DbOpsUtils.put(config, lockedSchool.id, { ...objInfo, lock: null }, Private.Projection, _ctx, options);
  },
};

module.exports = { ...Public };
