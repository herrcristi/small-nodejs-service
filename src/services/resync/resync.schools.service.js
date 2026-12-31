/**
 * Resync schools service: when all the references of each school are resynced
 *
 * the record of a school: {
 *   id: 'school1',
 *   waitingResyncTimestamp: '2026-12-28T10:01:00.000Z',
 *   lastResyncTimestamp: '2026-12-28T10:00:00.000Z',
 * }
 * - waitingResyncTimestamp: it has a saved resync of all its references (ResyncAllService), and since when (null:
 *   none); it is null again only at the end of the work, so when a process stops in the middle another one goes on
 * - lastResyncTimestamp: the last resync of all its references, the next regular one is ResyncDelay after it
 *
 * the records are in the global collection, together with the ones of the target services (ResyncLocksService), that
 * have a schoolID
 */
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');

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
      serviceName: ResyncConstants.DB.GlobalName,
      collection: await ResyncDatabase.globalCollection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
    };
  },

  /**
   * a time, as it is saved: now, with a delay (in ms), or before now with a negative one
   * example: at 10:00: 60000 -> '2026-12-28T10:01:00.000Z', -60000 -> '2026-12-28T09:59:00.000Z'
   */
  getTimestamp: (delay = 0) => new Date(Date.now() + delay).toISOString(),
};

const Public = {
  /**
   * the schools whose last resync was ResyncDelay ago and that have no saved one, the oldest first
   * returns { status, value: [{ id, lastResyncTimestamp }] } or { status, error }
   */
  getAllSchoolsToResync: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: {
        waitingResyncTimestamp: null,
        lastResyncTimestamp: { $lte: Private.getTimestamp(-ResyncConstants.ResyncDelay) },
      },
      projection: Private.Projection,
      sort: { lastResyncTimestamp: 1 },
    };
    return await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
  },

  /**
   * the next school with a saved resync: the one that waits the longest
   * triedSchoolsIDs: the schools that are not taken again
   * returns { status, value: { id }, or null when there is none } or { status, error }
   */
  getNextSchoolWaitingForResync: async (triedSchoolsIDs, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const filter = {
      filter: { id: { $nin: triedSchoolsIDs }, waitingResyncTimestamp: { $ne: null } },
      projection: Private.Projection,
      sort: { waitingResyncTimestamp: 1 },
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
        filter: { schoolID: null }, // not the records of the target services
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
      waitingResyncTimestamp: null,
      // a random time of the last 7 days: its first resync is in the next 7 days, and not all the schools are resynced
      // at once
      lastResyncTimestamp: Private.getTimestamp(-Math.random() * ResyncConstants.ResyncDelay),
    };
    const r = await DbOpsUtils.post(config, objInfo, _ctx);

    // another process posted it at the same time: it is not an error
    return r.status === 409 ? { status: 200, value: false } : r;
  },

  /**
   * delete the records of a school that was deleted: its own, and the ones of its target services (ResyncLocksService)
   * returns { status, value: true when it had one } or { status, error }
   */
  deleteSchoolResync: async (schoolID, _ctx) => {
    // without an id the filter would be the records of all the schools
    if (!schoolID) {
      const msg = 'No school for deleting its resync';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    const config = await Private.getConfig(_ctx);
    const filter = { $or: [{ id: schoolID }, { schoolID }] };
    const r = await DbOpsUtils.deleteAll(config, { filter }, _ctx);
    return r.error ? r : { status: 200, value: r.value > 0 };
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
   * since when a school waits for its saved resync
   * returns { status, value: waitingResyncTimestamp, null when it has none } or { status, error }: 404 without a record
   */
  getSchoolWaitingResyncTimestamp: async (schoolID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const r = await DbOpsUtils.getOne(config, schoolID, Private.Projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    return r.error ? r : { status: 200, value: r.value.waitingResyncTimestamp };
  },

  /**
   * set the result of the resync of a school, at the end of the work
   * waitingResyncTimestamp: the one from the start of the work; when another resync was saved meanwhile the school has
   *   a newer one, and nothing changes: that one is still to be done
   * objInfo: { waitingResyncTimestamp, lastResyncTimestamp? } what changes in its record
   * returns { status, value } or { status, error }: 409 when another resync was saved meanwhile
   */
  endSchoolResync: async (schoolID, waitingResyncTimestamp, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const options = { filter: { waitingResyncTimestamp } };
    return await DbOpsUtils.put(config, schoolID, objInfo, Private.Projection, _ctx, options);
  },
};

module.exports = { ...Public };
