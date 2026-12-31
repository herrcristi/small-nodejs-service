/**
 * Tests Utils
 */
const _ = require('lodash');
const sinon = require('sinon');

const TestConstants = require('./test-constants.js');

const JobsUtils = require('../core/utils/base-service.jobs.utils.js');
const ConfigServices = require('../services/config.services.js');
const CacheConfig = require('../services/cache/cache.config.js');
const EventsDatabase = require('../services/events/events.database.js');
const JobsDatabase = require('../services/jobs/jobs.database.js');
const ResyncDatabase = require('../services/resync/resync.database.js');
const SchoolsDatabase = require('../services/schools/schools.database.js');
const JobsRest = require('../services/rest/jobs.rest.js');
const UsersDatabase = require('../services/users/users.database.js');
const AdminsDatabase = require('../services/admins/admins.database.js');
const StudentsDatabase = require('../services/students/students.database.js');
const ProfessorsDatabase = require('../services/professors/professors.database.js');
const ClassesDatabase = require('../services/classes/classes.database.js');
const LocationsDatabase = require('../services/locations/locations.database.js');
const GroupsDatabase = require('../services/groups/groups.database.js');
const SchedulesDatabase = require('../services/schedules/schedules.database.js');

const Private = {
  // the cache was opened for the functional tests
  IsCacheOpened: false,
};

const Public = {
  /**
   * open the cache for the functional tests, once: it follows the changes of the database, as when the service runs (it
   * is closed in the unit tests, see hooks.js); with a database that is not a replica set it stays closed
   */
  openCache: async () => {
    if (Private.IsCacheOpened) {
      return;
    }
    Private.IsCacheOpened = true;
    const services = ConfigServices.Constants.Modes.alllocal[0].services;
    await CacheConfig.init(services.map((service) => service.ServiceName));
  },

  /**
   * call the resync of a service (it answers before its work), and wait for the end of the work (unit tests: the jobs
   * service is stubbed)
   * referencesInfo: { referenceServiceName, referenceIDs, previousIDs? }, or {} for all its objects
   * putJob: what the jobs service answers to an update of the job (updateNumber: 1, 2, ...); success without it
   * returns { state, count?, updatesCount }, or { status, error } when the call is refused
   *   state, count: the end of the job
   *   updatesCount: how many times the work updated its job, between its start and its end: after every step here, not
   *     only every 2 seconds
   */
  resync: async (service, referencesInfo, _ctx, putJob = null) => {
    const success = { status: 200, value: {} };
    const stubInterval = sinon.stub(JobsUtils.Constants, 'UpdateInterval').value(0);
    let updatesCount = 0;
    let endWork = null;
    const workEnded = new Promise((resolve) => (endWork = resolve));
    const stubPut = sinon.stub(JobsRest, 'put').callsFake(async (id, { state, params }) => {
      // the start of the job, then its end
      if (state === 'started') {
        return success;
      }
      if (params) {
        endWork({ state, ...params });
        return success;
      }

      // a step of the work
      updatesCount += 1;
      return putJob ? await putJob(updatesCount) : success;
    });

    const r = await service.resync({ job: { id: 'J1', tenantID: 'school1' }, ...referencesInfo }, _ctx);
    const result = r.error ? r : { ...(await workEnded), updatesCount };
    stubPut.restore();
    stubInterval.restore();
    return result;
  },

  /**
   * wait until something is as expected (functional tests: a work in the background, e.g. the users of a changed school)
   * check: async, it throws (chai) while it is not; after 5 seconds its error is thrown
   */
  waitUntil: async (check) => {
    const endAt = Date.now() + 5000;
    for (;;) {
      try {
        return await check();
      } catch (e) {
        if (Date.now() > endAt) {
          throw e;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  },

  /**
   * init database
   */
  initDatabase: async (_ctx) => {
    await Public.cleanupDatabase(_ctx);

    console.log(`\nInserting into database\n`);

    await (await EventsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Events));
    await (await SchoolsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Schools));
    await (await UsersDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Users));
    if (_ctx.tenantID) {
      await (await AdminsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Admins));
      await (await StudentsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Students));
      await (await ProfessorsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Professors));
      await (await ClassesDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Classes));
      await (await LocationsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Locations));
      await (await GroupsDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Groups));
      await (await SchedulesDatabase.collection(_ctx)).insertMany(_.cloneDeep(TestConstants.Schedules));
    }
  },

  /**
   * cleanup database
   */
  cleanupDatabase: async (_ctx) => {
    console.log(`\nCleaning up database\n`);

    await (await EventsDatabase.collection(_ctx)).deleteMany();
    await (await SchoolsDatabase.collection(_ctx)).deleteMany();
    await (await UsersDatabase.collection(_ctx)).deleteMany();
    await (await ResyncDatabase.globalCollection(_ctx)).deleteMany();
    if (_ctx.tenantID) {
      await (await EventsDatabase.collection(_ctx)).deleteMany();
      await (await JobsDatabase.collection(_ctx)).deleteMany();
      await (await JobsDatabase.innerJobsCollection(_ctx)).deleteMany();
      await (await ResyncDatabase.collection(_ctx)).deleteMany();
      await (await AdminsDatabase.collection(_ctx)).deleteMany();
      await (await StudentsDatabase.collection(_ctx)).deleteMany();
      await (await ProfessorsDatabase.collection(_ctx)).deleteMany();
      await (await ClassesDatabase.collection(_ctx)).deleteMany();
      await (await LocationsDatabase.collection(_ctx)).deleteMany();
      await (await GroupsDatabase.collection(_ctx)).deleteMany();
      await (await SchedulesDatabase.collection(_ctx)).deleteMany();
    }
    for (const school of TestConstants.Schools) {
      await (await EventsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await JobsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await JobsDatabase.innerJobsCollection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await ResyncDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await AdminsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await StudentsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await ProfessorsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await ClassesDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await LocationsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await GroupsDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
      await (await SchedulesDatabase.collection({ ..._ctx, tenantID: school.id })).deleteMany();
    }
  },
};

module.exports = {
  ...Public,
};
