const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');

const LocationsDatabase = require('../../../services/locations/locations.database.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');
const SchedulesReferencesService = require('../../../services/schedules/schedules.references.service.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const EventsDatabase = require('../../../services/events/events.database.js');

const LocationsConstants = require('../../../services/locations/locations.constants.js');
const TestsUtils = require('../../tests.utils.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Locations Functional', function () {
  let _ctx = { reqID: 'Test-Locations', tenantID: TestConstants.Schools[0].id, lang: 'en' };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(UsersAuthRest, 'validate').callsFake((objInfo) => {
      console.log(`\nUsersAuthRest.validate called`);
      // the caller is an admin of the school (it sees everything of it)
      const schools = [{ id: _ctx.tenantID, roles: ['admin'] }];
      return { status: 200, value: { userID: 'user.id', username: 'user.email', tenantVerified: true, schools } };
    });
    await TestsUtils.initDatabase(_ctx);
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * getAll with success
   */
  it('should getAll with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      data: [...testLocations],
      meta: {
        count: testLocations.length,
        moreThanCount: false,
        limit: 10000,
        skip: 0,
        sort: {
          name: 1,
        },
      },
    });
  }).timeout(10000);

  /**
   * getOne with success
   */
  it('should getOne with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = testLocations[0];

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}/${testLocation.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      ...testLocation,
    });
  }).timeout(10000);

  /**
   * post fail duplicate name
   */
  it('should post fail duplicate name', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = _.cloneDeep(testLocations[0]);

    delete testLocation.id;
    delete testLocation.type;
    delete testLocation._lang_en;

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${LocationsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testLocation });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check: a conflict, with the field that is already used (not the text of the database)
    chai.expect(res.status).to.equal(409);
    chai.expect(res.body.detail).to.equal('"name" is already used');
    chai.expect(JSON.stringify(res.body)).to.not.include('E11000');
  }).timeout(10000);

  /**
   * post with success
   */
  it('should post with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = _.cloneDeep(testLocations[0]);

    testLocation.name = 'new name';
    delete testLocation.id;
    delete testLocation.type;
    delete testLocation._lang_en;

    // check events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${LocationsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testLocation });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(201);
    chai.expect(res.body.id).to.exist;
    chai.expect(res.body.type).to.equal(testLocations[0].type);
    chai.expect(res.body.status).to.equal(LocationsConstants.Status.Active);
    chai.expect(res.body.createdTimestamp).to.exist;
    chai.expect(res.body.lastModifiedTimestamp).to.exist;

    // after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // do a get
    testLocation.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}/${testLocation.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.include({
      ...testLocation,
    });
    chai.expect(res.body._lang_en).to.exist;
    chai.expect(res.body._lang_ro).to.exist;
  }).timeout(10000);

  /**
   * delete with success: the schedule that references it keeps the referenced location (its name), with the status deleted
   */
  it('should delete with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = testLocations[0];
    const testLocationID = testLocation.id;

    testLocation.name = 'new name';
    delete testLocation.id;
    delete testLocation.type;
    delete testLocation._lang_en;

    // call put first to update users
    let res = await supertest(TestConstants.WebServer)
      .put(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testLocation });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.status).to.equal(200);

    // the location as it is before the delete (its last version)
    const lastLocation = await (
      await LocationsDatabase.collection(_ctx)
    ).findOne({ id: testLocationID }, { projection: { _id: 0, id: 1, name: 1, type: 1, status: 1, modifiedCount: 1 } });

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // call
    res = await supertest(TestConstants.WebServer)
      .delete(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testLocationID);

    // check: the schedule that uses it keeps it, marked deleted
    const schedule = await (await SchedulesDatabase.collection(_ctx)).findOne({ id: 'schedule1' });
    chai.expect(schedule.schedules[0].location.id).to.equal(testLocationID);
    chai.expect(schedule.schedules[0].location.name).to.equal('new name');
    chai.expect(schedule.schedules[0].location.status).to.equal('deleted');

    // case: a late notification of its last change, and the same delete delivered again: it stays deleted
    const rLate = await SchedulesReferencesService.notification(
      { serviceName: 'locations', modified: [lastLocation] },
      _ctx
    );
    chai.expect(rLate).to.deep.equal({ status: 200, value: [] });
    const rAgain = await SchedulesReferencesService.notification(
      { serviceName: 'locations', removed: [lastLocation] },
      _ctx
    );
    chai.expect(rAgain).to.deep.equal({ status: 200, value: [] });
    const scheduleAfter = await (await SchedulesDatabase.collection(_ctx)).findOne({ id: 'schedule1' });
    chai.expect(scheduleAfter.schedules[0].location).to.deep.equal(schedule.schedules[0].location);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // do a get
    testLocation.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}/${testLocation.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(404);
    chai.expect(res.body.message).to.include('Not found');
  }).timeout(10000);

  /**
   * put with success
   */
  it('should put with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = _.cloneDeep(testLocations[0]);
    const testLocationID = testLocation.id;

    testLocation.name = 'new name';
    delete testLocation.id;
    delete testLocation.type;
    delete testLocation._lang_en;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testLocation });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testLocationID);
    chai.expect(res.body.name).to.equal(testLocation.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testLocationID);
    chai.expect(res.body.name).to.equal(testLocation.name);
  }).timeout(10000);

  /**
   * patch with success
   */
  it('should patch with success', async () => {
    const testLocations = _.cloneDeep(TestConstants.Locations);
    const testLocation = testLocations[0];
    const testLocationID = testLocation.id;

    testLocation.name = 'new name';
    delete testLocation.id;
    delete testLocation.type;
    delete testLocation._lang_en;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ set: { ...testLocation } });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testLocationID);
    chai.expect(res.body.name).to.equal(testLocation.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${LocationsConstants.ApiPath}/${testLocationID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testLocationID);
    chai.expect(res.body.name).to.equal(testLocation.name);
  }).timeout(10000);
});
