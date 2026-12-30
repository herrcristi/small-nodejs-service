const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchedulesConstants = require('../../../services/schedules/schedules.constants.js');
const SchedulesReferencesService = require('../../../services/schedules/schedules.references.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the locations of the schedules: how its work ends; what it updates is tested with the database
 * (functional.resync.test.js)
 */
describe('Resync Locations', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const none = { status: 200, value: [] };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
  const chunkSize = SchedulesConstants.ResyncLocationsChunkSize;

  const room = { id: 'room', name: 'Room 1', status: 'active', modifiedCount: 5 };
  const deletedRoom = { id: 'room', status: 'deleted' };
  const isNotMarked = { 'location.id': 'room', 'location.status': { $ne: 'deleted' } };

  // the stubs of each test
  let stubLocations = null;
  let stubByIDs = null;
  let stubSchedules = null;
  let stubUpdate = null;

  const resync = async (info, putJob) => await TestsUtils.resync(SchedulesReferencesService, info, _ctx, putJob);
  const getInfo = (referenceIDs) => ({ referenceServiceName: 'locations', referenceIDs });

  before(async function () {});

  beforeEach(async function () {
    // the school has no classes (resync.classes.test.js)
    sinon.stub(ClassesRest, 'enumAll').resolves(none);

    stubLocations = sinon.stub(LocationsRest, 'enumAll').resolves(none);
    stubByIDs = sinon.stub(LocationsRest, 'getAllByIDs').resolves(none);
    stubSchedules = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    stubUpdate = sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 1, ids: ['one'] });
    sinon.stub(SchedulesRest, 'raiseNotification').resolves({ status: 200, value: true });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the locations, each one with its own write; then the deleted ones, that some schedules still have
   */
  it('should resync all the locations', async () => {
    // stub: a full chunk and one more location, and two schedules that still have the deleted room
    const locations = Array.from({ length: chunkSize + 1 }, (_, i) => ({ id: `location${i}`, name: 'Other' }));
    stubLocations.onCall(0).resolves({ status: 200, value: locations.slice(0, chunkSize) });
    stubLocations.onCall(1).resolves({ status: 200, value: locations.slice(chunkSize) });
    const schedules = [{ location: { id: 'room' } }, { location: { id: 'location0' } }];
    const stubDeleted = stubSchedules.onCall(1); // the first call is of the classes
    stubDeleted.resolves({ status: 200, value: [{ id: 'one', schedules }] });
    stubSchedules.onCall(2).resolves({ status: 200, value: [{ id: 'two', schedules }] });

    // call: each location changes one schedule
    const res = await resync({});
    chai.expect([res.state, res.count]).to.deep.equal(['success', chunkSize + 2]);

    // the locations: the fields that are kept, some at a time, on the primary
    const [query, , , options] = stubLocations.firstCall.args;
    chai.expect(query).to.equal('projection=id,name,type,status,address,createdTimestamp,modifiedCount');
    chai.expect(options).to.deep.equal({ chunkSize, ...readPrimary });

    // the search of the schedules with other locations, that are not marked already
    const otherIDs = { $nin: locations.map(({ id }) => id) };
    const isOther = { 'location.id': otherIDs, 'location.status': { $ne: 'deleted' } };
    chai.expect(stubSchedules.secondCall.args[1].filter).to.deep.equal({ schedules: { $elemMatch: isOther } });

    // the schedules are updated with each location; the deleted one is read by its id, and marked once
    const updates = stubUpdate.args.map(([config, ref, objInfo]) => [config.serviceName, ref.fieldName, objInfo]);
    const expected = [...locations, deletedRoom].map((location) => ['schedules', 'schedules[].location', location]);
    chai.expect(updates).to.deep.equal(expected);
    chai.expect(stubByIDs.args.map(([ids]) => ids)).to.deep.equal([['room']]);

    // no other service keeps the locations of the schedules
    chai.expect(SchedulesRest.raiseNotification.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * only some locations, by their ids: the ones that are not found were deleted, the schedules keep them, marked
   */
  it('should resync some locations', async () => {
    // stub: the room is found, the other ones were deleted
    stubByIDs.onCall(0).resolves({ status: 200, value: [room] });
    const deletedIDs = Array.from({ length: chunkSize }, (_, i) => `deleted${i}`);

    // call
    const res = await resync(getInfo(['room', ...deletedIDs]));
    chai.expect(res).to.deep.equal({ state: 'success', count: 1 + chunkSize, updatesCount: 2 });

    // check
    chai.expect(stubByIDs.args.map(([ids]) => ids.length)).to.deep.equal([chunkSize, 1]);
    const [, projection, , options] = stubByIDs.firstCall.args;
    chai.expect(projection).to.include({ id: 1, name: 1, address: 1, modifiedCount: 1, _id: 0 });
    chai.expect(options).to.deep.equal(readPrimary);
    chai.expect(stubUpdate.firstCall.args[2]).to.deep.equal(room);
    const marked = stubUpdate.args.slice(1).map(([, , objInfo]) => objInfo);
    chai.expect(marked).to.deep.equal(deletedIDs.map((id) => ({ id, status: 'deleted' })));

    // the ones that are marked already are not changed again
    stubUpdate.resetHistory();
    await resync(getInfo(['room']));
    chai.expect(stubUpdate.firstCall.args[4]).to.deep.equal({ filter: { schedules: { $elemMatch: isNotMarked } } });
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step
   */
  it('should stop when the job is cancelled', async () => {
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    const success = { status: 200, value: {} };

    // all the locations, cancelled at the second step
    stubLocations.resolves({ status: 200, value: [room] });
    const res = await resync({}, (updateNumber) => (updateNumber === 2 ? cancelled : success));
    chai.expect([res.state, res.updatesCount, stubLocations.callCount]).to.deep.equal(['failed', 2, 2]);
    chai.expect(stubSchedules.callCount).to.equal(1); // the one of the classes

    // some locations, cancelled at the first step
    const ids = Array.from({ length: chunkSize + 1 }, (_, i) => `location${i}`);
    const resIDs = await resync(getInfo(ids), () => cancelled);
    chai.expect([resIDs.state, stubByIDs.callCount]).to.deep.equal(['failed', 1]);
  }).timeout(10000);

  /**
   * a call that fails, or throws, ends the work and the job; no location is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    const found = { status: 200, value: [room] };
    const getState = async (info) => (await resync(info)).state;

    // the locations are not read, or the read throws: nothing is written
    stubLocations.resolves(error);
    stubByIDs.resolves(error);
    chai.expect(await getState({})).to.equal('failed');
    stubLocations.rejects(new Error('Failed'));
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(await getState(getInfo(['room']))).to.equal('failed');
    chai.expect(stubUpdate.callCount).to.equal(0);

    // the schedules are not updated: with the locations, and with a deleted one
    stubUpdate.resolves(error);
    stubLocations.resolves(found);
    chai.expect(await getState({})).to.equal('failed');
    stubByIDs.resolves(found);
    chai.expect(await getState(getInfo(['room', 'other']))).to.equal('failed');
    stubByIDs.resolves(none);
    chai.expect(await getState(getInfo(['room', 'other']))).to.equal('failed');
    chai.expect(stubUpdate.callCount).to.equal(3);

    // the schedules with other locations are not read
    stubLocations.resolves(none);
    stubSchedules.reset();
    stubSchedules.onFirstCall().resolves(none); // the one of the classes
    stubSchedules.resolves(error);
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(stubUpdate.callCount).to.equal(3);
  }).timeout(10000);
});
