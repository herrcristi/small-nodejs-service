const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const ProfessorsReferencesService = require('../../../services/professors/professors.references.service.js');
const ProfessorsReferencesUsersService = require('../../../services/professors/professors.references.users.service.js');
const SchedulesConstants = require('../../../services/schedules/schedules.constants.js');
const SchedulesReferencesService = require('../../../services/schedules/schedules.references.service.js');
const StudentsReferencesService = require('../../../services/students/students.references.service.js');
const StudentsReferencesUsersService = require('../../../services/students/students.references.users.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the classes of the students, professors and schedules: how its work ends; what it updates is tested
 * with the database (functional.resync.test.js)
 */
describe('Resync Classes', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const none = { status: 200, value: [] };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  // the services that have classes, and how many classes they read at a time (a class can have very many students)
  const targets = [
    { name: 'students', field: 'classes[]', service: StudentsReferencesService, chunkSize: 10 },
    { name: 'professors', field: 'classes[]', service: ProfessorsReferencesService, chunkSize: 1000 },
    { name: 'schedules', field: 'class', service: SchedulesReferencesService, chunkSize: 100 },
  ];

  const math = { id: 'math', name: 'Math', status: 'active', modifiedCount: 5 };
  const deletedMath = { ...math, status: 'deleted', modifiedCount: 6 }; // as the schedules keep it

  // an object that has a class: { id: 'one', classes: [{ id: 'math' }] }, or { id: 'one', class: { id: 'math' } }
  const getTarget = (name, schoolClass) => {
    return name === 'schedules' ? { id: 'one', class: schoolClass } : { id: 'one', classes: [schoolClass] };
  };

  /**
   * the writes, and the reads of the schedules
   */
  const stubDatabase = () => ({
    update: sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 1, ids: ['one'] }),
    delete: sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 }),
    getAll: sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'one', class: math }] }),
    getAllByIDs: sinon.stub(DbOpsUtils, 'getAllByIDs').resolves({ status: 200, value: [{ id: 'one' }] }),
  });
  const restore = (stubs) => stubs.forEach((stub) => stub.restore());

  before(async function () {});

  beforeEach(async function () {
    // the school has no users, no groups, no locations and no schedules (resync.users.test.js,
    // students.references.service.resync.test.js, resync.locations.test.js, resync.schedules.test.js)
    sinon.stub(StudentsReferencesUsersService, 'resyncAllUsers').resolves({ status: 200, value: 0 });
    sinon.stub(ProfessorsReferencesUsersService, 'resyncAllUsers').resolves({ status: 200, value: 0 });
    sinon.stub(GroupsRest, 'enumAll').resolves(none);
    sinon.stub(LocationsRest, 'enumAll').resolves(none);
    sinon.stub(SchedulesRest, 'enumAll').resolves(none);
    sinon.stub(SchedulesRest, 'raiseNotification').resolves({ status: 200, value: true });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the classes, each one with its own write; then the deleted ones, that some objects still have
   */
  it('should resync all the classes', async () => {
    for (const { name, field, service, chunkSize } of targets) {
      // stub: a full chunk and one more class, and an object that still has the deleted class math
      const allClasses = Array.from({ length: chunkSize + 1 }, (_, i) => ({ id: `class${i}`, name: 'Other' }));
      const stubClasses = sinon.stub(ClassesRest, 'enumAll').resolves(none);
      stubClasses.onCall(0).resolves({ status: 200, value: allClasses.slice(0, chunkSize) });
      stubClasses.onCall(1).resolves({ status: 200, value: allClasses.slice(chunkSize) });
      const stubByIDs = sinon.stub(ClassesRest, 'getAllByIDs').resolves(none);
      const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
      stubTargets.onCall(0).resolves({ status: 200, value: [getTarget(name, math)] });
      const stubs = stubDatabase();

      // call: each class changes one object
      const res = await TestsUtils.resync(service, {}, _ctx);
      chai.expect([res.state, res.count], name).to.deep.equal(['success', chunkSize + 2]);

      // the classes: the fields that are kept, some at a time, on the primary
      const [query, , , options] = stubClasses.firstCall.args;
      const fields = 'id,name,type,status,description,credits,required,createdTimestamp,modifiedCount';
      chai.expect(query, name).to.equal(`projection=${fields}`);
      chai.expect(options, name).to.deep.equal({ chunkSize, ...readPrimary });

      // the objects are updated with each class; the schedules keep the deleted one, the others lose it
      const isSchedules = name === 'schedules';
      const updates = stubs.update.args.map(([config, ref, objInfo]) => [config.serviceName, ref.fieldName, objInfo]);
      const updatedClasses = isSchedules ? [...allClasses, deletedMath] : allClasses;
      chai.expect(updates, name).to.deep.equal(updatedClasses.map((schoolClass) => [name, field, schoolClass]));
      const deletes = stubs.delete.args.map(([, , objInfo]) => objInfo);
      chai.expect(deletes, name).to.deep.equal(isSchedules ? [] : [{ id: 'math' }]);

      // the search of the objects with other classes, the schedules without the ones that are marked already
      const otherIDs = { $nin: allClasses.map(({ id }) => id) };
      const { filter } = stubTargets.firstCall.args[1];
      const otherClasses = { classes: { $elemMatch: { id: otherIDs } } };
      const otherClass = { 'class.id': otherIDs, 'class.status': { $ne: 'deleted' } };
      chai.expect(filter, name).to.deep.equal(isSchedules ? otherClass : otherClasses);
      chai.expect(stubByIDs.args.map(([ids]) => ids)).to.deep.equal([['math']]);

      restore([stubClasses, stubByIDs, stubTargets, ...Object.values(stubs)]);
    }
  }).timeout(10000);

  /**
   * only some classes, by their ids: the ones that are not found were deleted
   */
  it('should resync some classes', async () => {
    for (const { name, service, chunkSize } of targets) {
      // stub: math is found, the other ones were deleted
      const stubByIDs = sinon.stub(ClassesRest, 'getAllByIDs').resolves(none);
      stubByIDs.onCall(0).resolves({ status: 200, value: [math] });
      const stubs = stubDatabase();

      // call
      const deletedIDs = Array.from({ length: chunkSize }, (_, i) => `deleted${i}`);
      const referencesInfo = { referenceServiceName: 'classes', referenceIDs: ['math', ...deletedIDs] };
      const res = await TestsUtils.resync(service, referencesInfo, _ctx);
      chai.expect(res, name).to.deep.equal({ state: 'success', count: 1 + chunkSize, updatesCount: 2 });

      // check
      chai.expect(stubByIDs.args.map(([ids]) => ids.length)).to.deep.equal([chunkSize, 1]);
      const [, projection, , options] = stubByIDs.firstCall.args;
      chai.expect(projection, name).to.include({ id: 1, name: 1, credits: 1, modifiedCount: 1, _id: 0 });
      chai.expect(options, name).to.deep.equal(readPrimary);
      chai.expect(stubs.update.firstCall.args[2], name).to.deep.equal(math);
      if (name !== 'schedules') {
        chai.expect(stubs.delete.args.map(([, , { id }]) => id)).to.deep.equal(deletedIDs);
      }

      // a class can have very many students: their ids are not asked
      if (name === 'students') {
        const writeOptions = [stubs.update.firstCall.args[4], stubs.delete.firstCall.args[4]];
        chai.expect(writeOptions).to.deep.equal([{ withoutIDs: true }, { withoutIDs: true }]);
      }

      restore([stubByIDs, ...Object.values(stubs)]);
    }
  }).timeout(10000);

  /**
   * the schedules: a deleted class is marked with the newest fields that they have; a class that no schedule has, or
   * that is marked already, changes nothing
   */
  it('should mark the deleted class in the schedules', async () => {
    const service = SchedulesReferencesService;
    const referencesInfo = { referenceServiceName: 'classes', referenceIDs: ['math', 'art'] };
    sinon.stub(ClassesRest, 'getAllByIDs').resolves(none);
    const stubs = stubDatabase();
    stubs.getAll.onSecondCall().resolves(none);

    const res = await TestsUtils.resync(service, referencesInfo, _ctx);
    chai.expect(res).to.include({ state: 'success', count: 1 });
    chai.expect(stubs.update.args.map(([, , objInfo]) => objInfo)).to.deep.equal([deletedMath]);
    const [, filter, , options] = stubs.getAll.firstCall.args;
    chai.expect(filter).to.deep.include({
      filter: { 'class.id': 'math', 'class.status': { $ne: 'deleted' } },
      sort: { 'class.modifiedCount': -1 },
      limit: 1,
    });
    chai.expect(options).to.deep.equal(readPrimary);

    // it can not be read
    stubs.getAll.onThirdCall().resolves(error);
    chai.expect((await TestsUtils.resync(service, referencesInfo, _ctx)).state).to.equal('failed');
    chai.expect(stubs.update.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the students, professors and groups keep the class of their schedules: the changed schedules are notified, also
   * when the next class failed (the next try does not find them again)
   */
  it('should notify the schedules whose class changed', async () => {
    const service = SchedulesReferencesService;
    const referencesInfo = { referenceServiceName: 'classes', referenceIDs: ['math', 'art', 'music'] };
    const classes = referencesInfo.referenceIDs.map((id) => ({ id }));
    sinon.stub(ClassesRest, 'getAllByIDs').resolves({ status: 200, value: classes });
    const stubs = stubDatabase();
    const { raiseNotification } = SchedulesRest;

    // two of them have a changed schedule
    stubs.update.onCall(0).resolves({ status: 200, value: 1, ids: ['A'] });
    stubs.update.onCall(1).resolves({ status: 200, value: 0, ids: [] });
    stubs.update.onCall(2).resolves({ status: 200, value: 1, ids: ['B'] });
    const res = await TestsUtils.resync(service, referencesInfo, _ctx);
    chai.expect([res.state, res.count]).to.deep.equal(['success', 2]);
    chai.expect(stubs.getAllByIDs.args.map(([, ids]) => ids)).to.deep.equal([['A', 'B']]);
    chai.expect(raiseNotification.args).to.deep.equal([['modified', [{ id: 'one' }], _ctx]]);

    // the second one fails
    stubs.update.onCall(3).resolves({ status: 200, value: 1, ids: ['A'] });
    stubs.update.onCall(4).resolves(error);
    chai.expect((await TestsUtils.resync(service, referencesInfo, _ctx)).state).to.equal('failed');
    chai.expect(stubs.update.callCount).to.equal(5);
    chai.expect(stubs.getAllByIDs.lastCall.args[1]).to.deep.equal(['A']);
    chai.expect(raiseNotification.callCount).to.equal(2);

    // they can not be read, so they are not notified
    stubs.getAllByIDs.resolves(error);
    chai.expect((await TestsUtils.resync(service, referencesInfo, _ctx)).state).to.equal('failed');
    chai.expect(raiseNotification.callCount).to.equal(2);

    // nothing changed
    stubs.update.resolves({ status: 200, value: 0, ids: [] });
    chai.expect(await TestsUtils.resync(service, referencesInfo, _ctx)).to.include({ state: 'success', count: 0 });
    chai.expect(raiseNotification.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * very many changed schedules are read and notified some at a time; a read that fails does not stop the next ones
   */
  it('should notify the changed schedules some at a time', async () => {
    const service = SchedulesReferencesService;
    const referencesInfo = { referenceServiceName: 'classes', referenceIDs: ['math'] };
    sinon.stub(ClassesRest, 'getAllByIDs').resolves({ status: 200, value: [math] });
    const stubs = stubDatabase();
    const { NotifyChunkSize } = SchedulesConstants;
    const ids = Array.from({ length: NotifyChunkSize + 1 }, (_, i) => `schedule${i}`);
    stubs.update.resolves({ status: 200, value: ids.length, ids });

    const res = await TestsUtils.resync(service, referencesInfo, _ctx);
    chai.expect([res.state, res.count]).to.deep.equal(['success', ids.length]);
    const readIDs = stubs.getAllByIDs.args.map(([, someIDs]) => someIDs);
    chai.expect(readIDs).to.deep.equal([ids.slice(0, NotifyChunkSize), ids.slice(NotifyChunkSize)]);
    chai.expect(SchedulesRest.raiseNotification.callCount).to.equal(2);

    // the first ones can not be read: the next ones are notified, and the job is failed
    stubs.getAllByIDs.onCall(2).resolves(error);
    chai.expect((await TestsUtils.resync(service, referencesInfo, _ctx)).state).to.equal('failed');
    chai.expect(stubs.getAllByIDs.callCount).to.equal(4);
    chai.expect(SchedulesRest.raiseNotification.callCount).to.equal(3);
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step, the next references are not updated
   */
  it('should stop when the job is cancelled', async () => {
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    const success = { status: 200, value: {} };
    stubDatabase();
    const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    const stubClasses = sinon.stub(ClassesRest, 'enumAll').resolves({ status: 200, value: [math] });
    const stubByIDs = sinon.stub(ClassesRest, 'getAllByIDs').resolves({ status: 200, value: [math] });
    for (const { name, service, chunkSize } of targets) {
      // all the classes, cancelled at the second step
      stubClasses.resetHistory();
      const putJob = (updateNumber) => (updateNumber === 2 ? cancelled : success);
      const res = await TestsUtils.resync(service, {}, _ctx, putJob);
      chai.expect([res.state, res.updatesCount, stubClasses.callCount], name).to.deep.equal(['failed', 2, 2]);
      const nextCalls = [GroupsRest, LocationsRest, SchedulesRest].map((rest) => rest.enumAll.called);
      chai.expect(nextCalls, name).to.deep.equal([false, false, false]);
      chai.expect(stubTargets.called, name).to.equal(false);

      // some classes, cancelled at the first step
      stubByIDs.resetHistory();
      const referenceIDs = Array.from({ length: chunkSize + 1 }, (_, i) => `class${i}`);
      const referencesInfo = { referenceServiceName: 'classes', referenceIDs };
      const resIDs = await TestsUtils.resync(service, referencesInfo, _ctx, () => cancelled);
      chai.expect([resIDs.state, stubByIDs.callCount], name).to.deep.equal(['failed', 1]);
    }
  }).timeout(10000);

  /**
   * a call that fails, or throws, ends the work and the job; no class is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    const someClasses = { referenceServiceName: 'classes', referenceIDs: ['math', 'art'] };
    for (const { name, service } of targets) {
      const found = { status: 200, value: [math] };
      const stubClasses = sinon.stub(ClassesRest, 'enumAll');
      const stubByIDs = sinon.stub(ClassesRest, 'getAllByIDs').resolves(error);
      const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
      const stubs = stubDatabase();
      const getState = async (info) => (await TestsUtils.resync(service, info, _ctx)).state;
      const getWrites = () => stubs.update.callCount + stubs.delete.callCount;

      // the classes are not read, or the read throws: nothing is written
      stubClasses.resolves(error);
      chai.expect(await getState({}), name).to.equal('failed');
      stubClasses.rejects(new Error('Failed'));
      chai.expect(await getState({}), name).to.equal('failed');
      chai.expect(await getState(someClasses), name).to.equal('failed');
      chai.expect(getWrites(), name).to.equal(0);

      // the objects are not updated
      stubs.update.resolves(error);
      stubs.delete.resolves(error);
      stubClasses.resolves(found);
      chai.expect(await getState({}), name).to.equal('failed');
      stubByIDs.resolves(found);
      chai.expect(await getState(someClasses), name).to.equal('failed');
      chai.expect(getWrites(), name).to.equal(2);

      // the objects with other classes are not read
      stubClasses.resolves(none);
      stubTargets.resolves(error);
      chai.expect(await getState({}), name).to.equal('failed');
      chai.expect(getWrites(), name).to.equal(2);

      restore([stubClasses, stubByIDs, stubTargets, ...Object.values(stubs)]);
    }
  }).timeout(10000);

  /**
   * all the references: each one comes from another service; when the classes service is stopped the groups, the
   * locations and the schedules are still updated, and the job is failed
   */
  it('should update the next references when one of them fails', async () => {
    sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 1 });
    sinon.stub(ClassesRest, 'enumAll').resolves(error);
    const cases = [
      { service: StudentsReferencesService, name: 'students', rests: [GroupsRest, SchedulesRest] },
      { service: ProfessorsReferencesService, name: 'professors', rests: [SchedulesRest] },
    ];
    for (const { service, name, rests } of cases) {
      stubPut.resetHistory();
      rests.forEach((rest) => {
        rest.enumAll.reset();
        rest.enumAll.resolves(none);
        rest.enumAll.onFirstCall().resolves({ status: 200, value: [{ id: 'A' }] });
      });

      chai.expect((await TestsUtils.resync(service, {}, _ctx)).state, name).to.equal('failed');
      const updated = stubPut.args.map(([config, ref]) => [config.serviceName, ref.fieldName]);
      const expected = rests.map((rest) => [name, `${rest.Constants.ServiceName}[]`]);
      chai.expect(updated, name).to.deep.equal(expected);
    }

    // the locations of the schedules
    const stubUpdate = sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 1 });
    LocationsRest.enumAll.onFirstCall().resolves({ status: 200, value: [{ id: 'room' }] });
    chai.expect((await TestsUtils.resync(SchedulesReferencesService, {}, _ctx)).state).to.equal('failed');
    chai.expect(stubUpdate.args.map(([, ref]) => ref.fieldName)).to.deep.equal(['schedules[].location']);
  }).timeout(10000);
});
