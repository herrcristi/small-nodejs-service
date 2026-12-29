/**
 * Resync schools service: when each school is resynced, and by which process of the resync service
 *
 * the record of a school: {
 *   id: 'school1',
 *   sendAt: '2026-12-28T10:01:00.000Z',    when its failed notifications are sent (null: it has none)
 *   lastSavedID: 'N7',                     the last failed notification that was saved
 *   resyncAt: '2027-01-04T10:00:00.000Z',  when all its references are resynced
 *   lock: { id: 'L1', expiresAt: '...' },  the resync in progress (null: none)
 * }
 *
 * the resync service can have several processes (pods), and only one of them resyncs a school at a time
 * example: two processes see that the time of school1 has come
 * 1. both try to lock school1 (lock); the database lets only one of them write the lock, the other one gets 409
 * 2. the first process extends the lock at each step of its resync (extendLock): the lock expires after LockTime, so
 *    when the process stops in the middle another process can lock school1 later
 * 3. the first process unlocks school1 at the end, with its next times (unlock)
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncConstants = require('./resync.constants.js');
const ResyncDatabase = require('./resync.database.js');

const Private = {
  // the fields of a record that are read
  Projection: { _id: 0, id: 1, sendAt: 1, lastSavedID: 1, resyncAt: 1 },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS }
   */
  getConfig: async (_ctx) => {
    return {
      serviceName: ResyncConstants.SchoolsName,
      collection: await ResyncDatabase.schoolsCollection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
  },

  /**
   * the time after a delay (in ms), as it is saved
   * example: 60000 at 10:00 -> '2026-12-28T10:01:00.000Z'
   */
  getTimeAfter: (delay) => new Date(Date.now() + delay).toISOString(),

  /**
   * post the record of a school
   * objInfo: { sendAt?, lastSavedID? } its failed notifications, if it has some
   * returns { status, value } or { status, error }: 409 when it already has a record
   */
  postSchool: async (config, schoolID, objInfo, _ctx) => {
    // its first resync is at a random time of the next 7 days, so the schools are not resynced all at once
    const resyncAt = Private.getTimeAfter(Math.random() * ResyncConstants.ResyncDelay);
    return await DbOpsUtils.post(config, { id: schoolID, resyncAt, lock: null, ...objInfo }, _ctx);
  },

  /**
   * the schools whose time has come, the oldest first
   * fieldName: 'sendAt' or 'resyncAt'
   * returns { status, value: [{ id, sendAt, lastSavedID, resyncAt }] } or { status, error }
   */
  getAllByTime: async (fieldName, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: { [fieldName]: { $lte: new Date().toISOString() } },
      projection: Private.Projection,
      sort: { [fieldName]: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },
};

const Public = {
  /**
   * the schools whose failed notifications are to be sent now (sendAt has passed)
   * returns { status, value: [{ id, sendAt, lastSavedID, resyncAt }] } or { status, error }
   */
  getAllToSend: async (_ctx) => await Private.getAllByTime('sendAt', _ctx),

  /**
   * the schools whose references are to be resynced now (resyncAt has passed)
   * returns { status, value: [{ id, sendAt, lastSavedID, resyncAt }] } or { status, error }
   */
  getAllToResync: async (_ctx) => await Private.getAllByTime('resyncAt', _ctx),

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
  post: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await Private.postSchool(config, schoolID, {}, _ctx);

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
   * set that failed notifications of a school were saved: they are sent after SendDelay
   * called after they were saved: a resync that ends at the same time either has sent them, or sees another lastSavedID
   * and keeps the time that is set here (see unlock)
   * lastSavedID: the id of the last saved notification
   * returns { status, value } or { status, error }
   */
  setSaved: async (schoolID, lastSavedID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = { sendAt: Private.getTimeAfter(ResyncConstants.SendDelay), lastSavedID };

    // 1. the school has a record, the usual case
    const r = await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx);
    if (r.status !== 404) {
      return r;
    }

    // 2. it has none yet
    const rPost = await Private.postSchool(config, schoolID, objInfo, _ctx);
    if (rPost.status !== 409) {
      return rPost;
    }

    // 3. another process posted it at the same time
    return await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx);
  },

  /**
   * lock a school for a resync: no other process resyncs it until it is unlocked, or until the lock expires
   * fieldName: 'sendAt' or 'resyncAt': only when this time has come (another process may have already done it); null:
   *   at any time
   * returns { status, value: lockedSchool } or { status, error }: 409 when it is locked, or its time has not come, 404
   *   without a record
   *   lockedSchool: { id, lastSavedID, lockID } for extendLock and unlock
   */
  lock: async (schoolID, fieldName, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const lockID = CommonUtils.uuidc();
    const lock = { id: lockID, expiresAt: Private.getTimeAfter(ResyncConstants.LockTime) };

    // the lock is written only if the school is not locked, or its lock has expired
    const now = new Date().toISOString();
    const filter = { $or: [{ lock: null }, { 'lock.expiresAt': { $lt: now } }] };
    if (fieldName) {
      filter[fieldName] = { $lte: now };
    }

    const r = await DbOpsUtils.put(config, schoolID, { lock }, Private.Projection, _ctx, { filter });
    return r.error ? r : { status: 200, value: { id: schoolID, lastSavedID: r.value.lastSavedID, lockID } };
  },

  /**
   * extend the lock of a school, at each step of its resync
   * lockedSchool: the value of lock
   * returns { status, value: true } when the resync goes on, or { status, error } when it must stop
   *   409: the lock has expired (the last step was too slow) and another process has the school now
   *   404: the school was deleted
   */
  extendLock: async (lockedSchool, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const objInfo = { 'lock.expiresAt': Private.getTimeAfter(ResyncConstants.LockTime) };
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
   * unlock a school at the end of its resync, with its next times
   * lockedSchool: the value of lock
   * result: { isSent, resyncDelay? }
   *   isSent: true when all its failed notifications were sent, false: they are sent again after SendRetryDelay
   *   resyncDelay: all its references are resynced again after this time; without it resyncAt stays (only the
   *     notifications were sent)
   * returns { status, value: { isSavedMeanwhile } } or { status, error }: 409 or 404 when the school is not locked by
   *   this resync anymore
   *   isSavedMeanwhile: true when other notifications were saved after the lock, and maybe not sent
   */
  unlock: async (lockedSchool, result, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const { id, lockID } = lockedSchool;
    const objInfo = { lock: null };
    if (result.resyncDelay !== undefined) {
      objInfo.resyncAt = Private.getTimeAfter(result.resyncDelay);
    }

    // 1. no notification was saved after the lock (the same lastSavedID): nothing more to send, or only what has failed
    const sendAt = result.isSent ? null : Private.getTimeAfter(ResyncConstants.SendRetryDelay);
    const isLastSaved = { 'lock.id': lockID, lastSavedID: lockedSchool.lastSavedID ?? null };
    const options = { filter: isLastSaved };
    const r = await DbOpsUtils.put(config, id, { ...objInfo, sendAt }, Private.Projection, _ctx, options);
    if (r.status !== 409) {
      return r.error ? r : { status: 200, value: { isSavedMeanwhile: false } };
    }

    // 2. others were saved meanwhile: sendAt stays, it is the time of the new ones
    const isLocked = { filter: { 'lock.id': lockID } };
    const rSaved = await DbOpsUtils.put(config, id, objInfo, Private.Projection, _ctx, isLocked);
    return rSaved.error ? rSaved : { status: 200, value: { isSavedMeanwhile: true } };
  },
};

module.exports = { ...Public };
