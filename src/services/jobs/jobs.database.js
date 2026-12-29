/**
 * Database
 */
const DBMgr = require('../../core/utils/database-manager.utils.js');

const JobsConstants = require('./jobs.constants.js');

const Private = {
  DB: null,

  /**
   * the collection of a tenant, with its indexes (added once in this process)
   * name: JobsConstants.ServiceName or JobsConstants.InnerJobsName
   */
  getCollection: async (name, createIndexes, _ctx) => {
    if (!_ctx.tenantID) {
      console.log(`\nNo tenant for getting ${name} collection. Stack: ${new Error().stack}`);
      return null;
    }

    // the collections are per tenant
    const collName = `${name}_${_ctx.tenantID}`;

    await createIndexes(collName, _ctx);
    return Private.DB?.collection(collName);
  },
};

const Public = {
  /**
   * init
   */
  init: async (_ctx) => {
    Private.DB = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    console.log('\nJobs database inited');
  },

  /**
   * get collection: the jobs of a tenant
   */
  collection: async (_ctx) => {
    return await Private.getCollection(JobsConstants.ServiceName, Public.createIndexes, _ctx);
  },

  /**
   * get collection of the inner jobs of a tenant (both levels)
   */
  innerJobsCollection: async (_ctx) => {
    return await Private.getCollection(JobsConstants.InnerJobsName, Public.createInnerJobsIndexes, _ctx);
  },

  /**
   * the configs of the database calls (DbOpsUtils) of a tenant: of its jobs and of their inner jobs
   * returns { jobs, innerJobs }, each one { serviceName, collection, maxTimeMS }
   */
  getConfigs: async (_ctx) => {
    const maxTimeMS = DBMgr.getMaxTimeMS(); // the time limit of each database call
    const jobs = await Public.collection(_ctx);
    const innerJobs = await Public.innerJobsCollection(_ctx);
    return {
      jobs: { serviceName: JobsConstants.ServiceName, collection: jobs, maxTimeMS },
      innerJobs: { serviceName: JobsConstants.InnerJobsName, collection: innerJobs, maxTimeMS },
    };
  },

  /**
   * drop the collections of a tenant (a school that was deleted): its jobs and their inner jobs, with their indexes; a
   * tenant is required (a school that is already dropped is not an error)
   * example: { tenantID: 'school1' } -> jobs_school1 and jobs-inner_school1 are dropped -> { status: 200, value: true }
   */
  drop: async (_ctx) => {
    if (!_ctx.tenantID) {
      const msg = 'No tenant for dropping the jobs collections';
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    let dropped = false;
    let failure = null; // the first failure (the other collection is still dropped)
    for (const name of [JobsConstants.ServiceName, JobsConstants.InnerJobsName]) {
      const r = await DBMgr.dropCollection(Private.DB, `${name}_${_ctx.tenantID}`, _ctx);
      if (r.error) {
        failure ??= r;
        continue;
      }
      dropped ||= r.value;
    }

    return failure || { status: 200, value: dropped };
  },

  /**
   * index: the jobs; a school has only a few of them (they expire), so the list needs no index of its own (each index of
   * each school is one more file of the database)
   */
  createIndexes: async (collName, _ctx) => {
    const addIndex = await DBMgr.addIndexes(Private.DB, collName, _ctx);
    if (!addIndex) {
      return;
    }

    const coll = Private.DB?.collection(collName);
    await coll?.createIndex({ id: 1 }, { unique: true });
    await coll?.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // the database removes the old jobs

    console.log(`\nIndexes added for ${collName}`);
  },

  /**
   * index: the inner jobs
   */
  createInnerJobsIndexes: async (collName, _ctx) => {
    const addIndex = await DBMgr.addIndexes(Private.DB, collName, _ctx);
    if (!addIndex) {
      return;
    }

    const coll = Private.DB?.collection(collName);
    await coll?.createIndex({ id: 1 }, { unique: true });
    // all the inner jobs of a job; the inner jobs of a parent, read at each change of one of them (without their state: a
    // key that changes during the read could hide one of them, and its parent would be set without it)
    await coll?.createIndex({ jobID: 1, parentID: 1 });
    await coll?.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // the database removes the old ones

    console.log(`\nIndexes added for ${collName}`);
  },
};

module.exports = { ...Public };
