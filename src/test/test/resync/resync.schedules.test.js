const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const GroupsReferencesService = require('../../../services/groups/groups.references.service.js');
const ProfessorsReferencesService = require('../../../services/professors/professors.references.service.js');
const ProfessorsReferencesUsersService = require('../../../services/professors/professors.references.users.service.js');
const StudentsReferencesService = require('../../../services/students/students.references.service.js');
const StudentsReferencesUsersService = require('../../../services/students/students.references.users.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the schedules of the students, professors and groups: how its work ends; what it updates is tested with
 * the database (functional.resync.test.js, functional.database.test.js)
 */
describe('Resync Schedules', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const none = { status: 200, value: [] };

  // the services that have schedules, and how many schedules they read at a time (a schedule can have many students)
  const targets = [
    // the students are updated some at a time, and the job after each time: one update more
    { name: 'students', service: StudentsReferencesService, chunkSize: 100, updatesCount: 3 },
    { name: 'professors', service: ProfessorsReferencesService, chunkSize: 1000, updatesCount: 2 },
    {
      name: 'groups',
      service: GroupsReferencesService,
      chunkSize: 1000,
      updatesCount: 2,
      deleteOptions: { keepModifiedCount: true }, // the students and the schedules reference the groups too
    },
  ];

  // a schedule with two objects of the target service in its list
  const chess = { id: 'A', name: 'Chess', modifiedCount: 5 };
  const getSchedule = (name) => ({ ...chess, [name]: [{ id: 'one' }, { id: 'two' }] });

  before(async function () {});

  beforeEach(async function () {
    // the school has no users, no classes and no groups (resync.users.test.js, resync.classes.test.js,
    // students.references.service.resync.test.js)
    sinon.stub(StudentsReferencesUsersService, 'resyncAllUsers').resolves({ status: 200, value: 0 });
    sinon.stub(ProfessorsReferencesUsersService, 'resyncAllUsers').resolves({ status: 200, value: 0 });
    sinon.stub(ClassesRest, 'enumAll').resolves(none);
    sinon.stub(GroupsRest, 'enumAll').resolves(none);
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the schedules, with the ids of the objects in their list; then the deleted ones, that some objects still have
   */
  it('should resync all the schedules', async () => {
    for (const { name, service, chunkSize } of targets) {
      // stub: a full chunk and one more schedule, and an object that still has a deleted one
      const others = Array.from({ length: chunkSize }, (_, i) => ({ id: `schedule${i}`, name: 'Other' }));
      const allSchedules = [getSchedule(name), ...others];
      const stubSchedules = sinon.stub(SchedulesRest, 'enumAll').resolves(none);
      stubSchedules.onCall(0).resolves({ status: 200, value: allSchedules.slice(0, chunkSize) });
      stubSchedules.onCall(1).resolves({ status: 200, value: allSchedules.slice(chunkSize) });
      const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
      const stubSearch = stubTargets.withArgs(
        sinon.match.any,
        sinon.match(({ filter }) => filter.schedules)
      );
      stubSearch.onCall(0).resolves({ status: 200, value: [{ id: 'one', schedules: [{ id: 'A' }, { id: 'B' }] }] });
      stubSearch.onCall(1).resolves(none);
      const stubByIDs = sinon.stub(SchedulesRest, 'getAllByIDs').resolves(none);
      const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 0, ids: [] });
      stubPut.onCall(0).resolves({ status: 200, value: 10, ids: [] });
      stubPut.onCall(1).resolves({ status: 200, value: 1, ids: [] });
      const stubDelete = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 100, ids: [] });

      // call
      const res = await TestsUtils.resync(service, {}, _ctx);
      chai.expect([res.state, res.count], name).to.deep.equal(['success', 111]);

      // the schedules: the fields that are kept and the ids of the list, some at a time, on the primary
      const [query, , , options] = stubSchedules.firstCall.args;
      const fields = `id,name,type,status,class,createdTimestamp,modifiedCount,${name}.id`;
      chai.expect(query).to.equal(`projection=${fields}`);
      chai.expect(options, name).to.deep.equal({ chunkSize, readPreference: DbOpsUtils.Constants.ReadPrimary });

      // the objects are updated with these schedules: a chunk, then 1 (the deleted one is not found)
      const puts = stubPut.args.map(([config, ref, objs]) => [config.serviceName, ref.fieldName, objs.length]);
      chai.expect(puts.filter(([, , count]) => count)).to.deep.equal([
        [name, 'schedules[]', chunkSize],
        [name, 'schedules[]', 1],
      ]);
      const [firstSchedule, secondSchedule] = stubPut.firstCall.args[2];
      chai.expect(firstSchedule, name).to.deep.equal({ objInfo: chess, targetsIDs: ['one', 'two'] });
      chai.expect(secondSchedule, name).to.deep.equal({ objInfo: others[0], targetsIDs: [] });

      // the objects that have other schedules; only the unknown schedule is read, and it does not exist anymore
      const otherSchedules = { schedules: { $elemMatch: { id: { $nin: allSchedules.map(({ id }) => id) } } } };
      const filters = stubSearch.args.map(([, { filter }]) => filter);
      chai.expect(filters, name).to.deep.equal([otherSchedules, otherSchedules]);
      chai.expect(stubByIDs.args.map(([ids]) => ids)).to.deep.equal([['B']]);
      chai.expect(stubDelete.args.map(([, , objInfo]) => objInfo)).to.deep.equal([{ id: 'B' }]);

      [stubSchedules, stubTargets, stubByIDs, stubPut, stubDelete].forEach((stub) => stub.restore());
    }
  }).timeout(10000);

  /**
   * only some schedules, by their ids: the ones that are not found were deleted
   */
  it('should resync some schedules', async () => {
    for (const { name, service, chunkSize, updatesCount, deleteOptions } of targets) {
      // stub
      const stubByIDs = sinon.stub(SchedulesRest, 'getAllByIDs').resolves(none);
      stubByIDs.onCall(0).resolves({ status: 200, value: [getSchedule(name)] });
      const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 0, ids: [] });
      stubPut.onCall(0).resolves({ status: 200, value: 2, ids: [] });
      const stubDelete = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1, ids: [] });

      // call
      const deletedIDs = Array.from({ length: chunkSize }, (_, i) => `deleted${i}`);
      const referencesInfo = { referenceServiceName: 'schedules', referenceIDs: ['A', ...deletedIDs] };
      const res = await TestsUtils.resync(service, referencesInfo, _ctx);
      chai.expect(res, name).to.deep.equal({ state: 'success', count: 2 + chunkSize, updatesCount });

      // the schedules are read on the primary, with the ids of their list
      chai.expect(stubByIDs.args.map(([ids]) => ids.length)).to.deep.equal([chunkSize, 1]);
      const [, projection, , options] = stubByIDs.firstCall.args;
      chai.expect(projection, name).to.include({ id: 1, name: 1, class: 1, modifiedCount: 1, [`${name}.id`]: 1 });
      chai.expect(options).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });

      // the found one is updated, the other ones are deleted; an object that is changed meanwhile keeps its own
      chai.expect(stubPut.firstCall.args[2]).to.deep.equal([{ objInfo: chess, targetsIDs: ['one', 'two'] }]);
      chai.expect(stubPut.firstCall.args[4].filter.lastModifiedTimestamp.$not.$gte).to.be.a('string');
      chai.expect(stubDelete.args.map(([, , { id }]) => id)).to.deep.equal(deletedIDs);
      chai.expect(stubDelete.firstCall.args[4], name).to.deep.equal(deleteOptions);

      [stubByIDs, stubPut, stubDelete].forEach((stub) => stub.restore());
    }
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step
   */
  it('should stop when the job is cancelled', async () => {
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    const success = { status: 200, value: {} };
    const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 1, ids: [] });
    sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1, ids: [] });
    for (const { name, service, chunkSize } of targets) {
      // stub: there are always other schedules
      const found = { status: 200, value: [getSchedule(name)] };
      const stubSchedules = sinon.stub(SchedulesRest, 'enumAll').resolves(found);
      const stubByIDs = sinon.stub(SchedulesRest, 'getAllByIDs').resolves(found);
      stubTargets.resetHistory();

      // all the schedules, cancelled at the second step
      const putJob = (updateNumber) => (updateNumber === 2 ? cancelled : success);
      const res = await TestsUtils.resync(service, {}, _ctx, putJob);
      chai.expect([res.state, res.updatesCount], name).to.deep.equal(['failed', 2]);
      chai.expect(stubSchedules.callCount, name).to.equal(2);
      chai.expect(stubTargets.args.filter(([, { filter }]) => filter.schedules)).to.deep.equal([]);

      // some schedules, cancelled at the first step
      const referenceIDs = Array.from({ length: chunkSize + 1 }, (_, i) => `schedule${i}`);
      const referencesInfo = { referenceServiceName: 'schedules', referenceIDs };
      const resIDs = await TestsUtils.resync(service, referencesInfo, _ctx, () => cancelled);
      chai.expect([resIDs.state, stubByIDs.callCount], name).to.deep.equal(['failed', 1]);

      [stubSchedules, stubByIDs].forEach((stub) => stub.restore());
    }
  }).timeout(20000);

  /**
   * a call that fails, or throws, ends the work and the job; no schedule is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    for (const { name, service } of targets) {
      const found = { status: 200, value: [getSchedule(name)] };
      const stubSchedules = sinon.stub(SchedulesRest, 'enumAll');
      const stubByIDs = sinon.stub(SchedulesRest, 'getAllByIDs').resolves(error);
      const stubTargets = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
      const stubOther = stubTargets.withArgs(
        sinon.match.any,
        sinon.match(({ filter }) => filter.schedules)
      );
      stubOther.resolves(error);
      const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves(error);
      const stubDelete = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves(error);
      const getCalls = () => [stubPut.callCount, stubDelete.callCount, stubOther.callCount];
      const getState = async (info) => (await TestsUtils.resync(service, info, _ctx)).state;
      const someSchedules = { referenceServiceName: 'schedules', referenceIDs: ['A', 'B'] };

      // the schedules are not read, or the read throws: nothing is written
      stubSchedules.resolves(error);
      chai.expect(await getState({}), name).to.equal('failed');
      stubSchedules.rejects(new Error('Failed'));
      chai.expect(await getState({}), name).to.equal('failed');
      chai.expect(await getState(someSchedules), name).to.equal('failed');
      chai.expect(getCalls(), name).to.deep.equal([0, 0, 0]);

      // all the schedules: the objects are not updated, then the ones with other schedules are not read
      stubSchedules.resolves(found);
      chai.expect(await getState({}), name).to.equal('failed');
      chai.expect(getCalls(), name).to.deep.equal([1, 0, 0]);
      stubSchedules.resolves(none);
      chai.expect(await getState({}), name).to.equal('failed');
      chai.expect(getCalls(), name).to.deep.equal([1, 0, 1]);

      // some schedules: the objects are not updated, then the deleted schedule stays
      stubByIDs.resolves(found);
      chai.expect(await getState(someSchedules), name).to.equal('failed');
      chai.expect(getCalls(), name).to.deep.equal([2, 0, 1]);
      stubPut.resolves({ status: 200, value: 0, ids: [] });
      chai.expect(await getState(someSchedules), name).to.equal('failed');
      chai.expect(getCalls(), name).to.deep.equal([3, 1, 1]);

      [stubSchedules, stubByIDs, stubTargets, stubPut, stubDelete].forEach((stub) => stub.restore());
    }
  }).timeout(20000);
});
