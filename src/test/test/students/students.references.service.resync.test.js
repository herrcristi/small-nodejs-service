const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const StudentsReferencesService = require('../../../services/students/students.references.service.js');
const StudentsReferencesUsersService = require('../../../services/students/students.references.users.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the groups of the students: how its work ends; what it updates is tested with the database
 * (functional.resync.test.js, functional.database.test.js)
 */
describe('Students References Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const chess = { id: 'A', name: 'Chess', modifiedCount: 5, students: [{ id: 'jane' }, { id: 'john' }] };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };

  /**
   * the students that have other groups than the ones of the school (the searches of the other references find nothing)
   */
  const stubStudentsWithGroups = () => {
    const stub = sinon.stub(DbOpsUtils, 'enumAll').resolves({ status: 200, value: [] });
    const isGroupsSearch = sinon.match(({ filter }) => !!filter.groups);
    return stub.withArgs(sinon.match.any, isGroupsSearch).resolves({ status: 200, value: [] });
  };

  before(async function () {});

  beforeEach(async function () {
    // the school has no users, no classes and no schedules (resync.users.test.js, resync.classes.test.js,
    // resync.schedules.test.js)
    sinon.stub(StudentsReferencesUsersService, 'resyncAllUsers').resolves({ status: 200, value: 0 });
    sinon.stub(ClassesRest, 'enumAll').resolves({ status: 200, value: [] });
    sinon.stub(SchedulesRest, 'enumAll').resolves({ status: 200, value: [] });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the groups, with the ids of their students; then the deleted groups, that only some students still have
   */
  it('should resync the groups of all the students', async () => {
    // stub: 101 groups, and a student that still has a deleted one
    const { students, ...chessOnly } = chess;
    const others = Array.from({ length: 100 }, (_, i) => ({ id: `group${i}`, name: `Group ${i}`, modifiedCount: 1 }));
    const allGroups = [chess, ...others];
    const stubGroups = sinon.stub(GroupsRest, 'enumAll');
    stubGroups.onCall(0).resolves({ status: 200, value: allGroups.slice(0, 100) });
    stubGroups.onCall(1).resolves({ status: 200, value: allGroups.slice(100) });
    stubGroups.onCall(2).resolves({ status: 200, value: [] });
    const stubStudents = stubStudentsWithGroups();
    stubStudents.onCall(0).resolves({ status: 200, value: [{ id: 'jane', groups: [{ id: 'A' }, { id: 'B' }] }] });
    const stubByIDs = sinon.stub(GroupsRest, 'getAllByIDs').resolves({ status: 200, value: [] });
    const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences');
    stubPut.onCall(0).resolves({ status: 200, value: 10 });
    stubPut.onCall(1).resolves({ status: 200, value: 1 });
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 100 });

    // call
    const res = await TestsUtils.resync(StudentsReferencesService, {}, _ctx);
    chai.expect([res.state, res.count]).to.deep.equal(['success', 111]);

    // the groups: the fields that a student keeps and the ids of their students, 100 groups at a time, on the primary
    const [query, , , options] = stubGroups.firstCall.args;
    const fields = 'id,name,type,description,status,schedules,createdTimestamp,modifiedCount,students.id';
    chai.expect(query).to.equal(`projection=${fields}`);
    chai.expect(options).to.deep.equal({ chunkSize: 100, readPreference: DbOpsUtils.Constants.ReadPrimary });

    // the students are updated with these groups: 100, then 1 (the deleted group is not found)
    chai.expect(stubPut.args.map(([, ref, groups]) => [ref.fieldName, groups.length])).to.deep.equal([
      ['groups[]', 100],
      ['groups[]', 1],
    ]);
    const [firstGroup, secondGroup] = stubPut.firstCall.args[2];
    chai.expect(firstGroup).to.deep.equal({ objInfo: chessOnly, targetsIDs: students.map(({ id }) => id) });
    chai.expect(secondGroup).to.deep.equal({ objInfo: others[0], targetsIDs: [] });

    // the students that have other groups; only the unknown group is read, and it does not exist anymore
    const otherGroups = { groups: { $elemMatch: { id: { $nin: allGroups.map(({ id }) => id) } } } };
    chai.expect(stubStudents.args[0][1].filter).to.deep.equal(otherGroups);
    chai.expect(stubByIDs.args.map(([ids]) => ids)).to.deep.equal([['B']]);
    const deletes = stubDelete.args.map(([, , objInfo, , options]) => [objInfo, options]);
    chai.expect(deletes).to.deep.equal([[{ id: 'B' }, { keepModifiedCount: true }]]);
  }).timeout(10000);

  /**
   * a database call has 30 s, so it updates 10,000 students at most: the groups (or the schedules) that are read
   * together need several calls when they have many students, and the job can be cancelled between two of them
   */
  it('should update 10,000 students at most in a database call', async () => {
    // stub: 3 groups with 6000, 4000 and 1 students
    const getStudents = (count) => Array.from({ length: count }, (_, i) => ({ id: `student${i}` }));
    const objs = [6000, 4000, 1].map((count, i) => ({ id: `${i}`, modifiedCount: 1, students: getStudents(count) }));
    const found = { status: 200, value: objs };
    const none = { status: 200, value: [] };
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    sinon.stub(GroupsRest, 'enumAll').resolves(none);
    const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 5 });
    for (const [referenceServiceName, rest] of [
      ['groups', GroupsRest],
      ['schedules', SchedulesRest],
    ]) {
      sinon.stub(rest, 'getAllByIDs').resolves(found);
      const getCalls = () => stubPut.args.map(([, , chunk]) => chunk.map(({ targetsIDs }) => targetsIDs.length));

      // some of them, then all of them
      for (const info of [{ referenceServiceName, referenceIDs: ['0', '1', '2'] }, {}]) {
        rest.enumAll.onCall(0).resolves(found);
        rest.enumAll.resetHistory();
        stubPut.resetHistory();
        const res = await TestsUtils.resync(StudentsReferencesService, info, _ctx);
        chai.expect([res.state, res.count], referenceServiceName).to.deep.equal(['success', 10]);
        chai.expect(getCalls(), referenceServiceName).to.deep.equal([[6000, 4000], [1]]);

        // cancelled after the first call
        rest.enumAll.resetHistory();
        stubPut.resetHistory();
        const resCancel = await TestsUtils.resync(StudentsReferencesService, info, _ctx, () => cancelled);
        chai.expect(resCancel.state, referenceServiceName).to.equal('failed');
        chai.expect(getCalls(), referenceServiceName).to.deep.equal([[6000, 4000]]);
      }
      rest.enumAll.resolves(none);
      rest.enumAll.onCall(0).resolves(none);
    }
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step
   */
  it('should stop when the job is cancelled', async () => {
    // stub: there are always other groups
    const stubGroups = sinon.stub(GroupsRest, 'enumAll').resolves({ status: 200, value: [chess] });
    const stubStudents = stubStudentsWithGroups();
    const stubByIDs = sinon.stub(GroupsRest, 'getAllByIDs').resolves({ status: 200, value: [chess] });
    sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 1 });
    sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 0 });
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    const success = { status: 200, value: {} };

    // all the groups, cancelled at the second step
    const putJob = (updateNumber) => (updateNumber === 2 ? cancelled : success);
    const res = await TestsUtils.resync(StudentsReferencesService, {}, _ctx, putJob);
    chai.expect([res.state, res.updatesCount]).to.deep.equal(['failed', 2]);
    chai.expect([stubGroups.callCount, stubStudents.callCount]).to.deep.equal([2, 0]);

    // some groups, 100 at a time, cancelled at the first step
    const referenceIDs = Array.from({ length: 250 }, (_, i) => `group${i}`);
    const referencesInfo = { referenceServiceName: 'groups', referenceIDs };
    const resIDs = await TestsUtils.resync(StudentsReferencesService, referencesInfo, _ctx, () => cancelled);
    chai.expect([resIDs.state, stubByIDs.callCount]).to.deep.equal(['failed', 1]);
    chai.expect(stubByIDs.firstCall.args[0]).to.have.length(100);
  }).timeout(10000);

  /**
   * a call that fails, or throws, ends the work and the job; no group is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    const stubGroups = sinon.stub(GroupsRest, 'enumAll');
    const stubStudents = stubStudentsWithGroups().resolves(error);
    const stubByIDs = sinon.stub(GroupsRest, 'getAllByIDs').resolves(error);
    const stubPut = sinon.stub(DbOpsUtils, 'putManyReferences').resolves(error);
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves(error);
    const getCalls = () => [stubPut.callCount, stubDelete.callCount, stubStudents.callCount];
    const someGroups = { referenceServiceName: 'groups', referenceIDs: ['A', 'B'] };
    const getState = async (info) => (await TestsUtils.resync(StudentsReferencesService, info, _ctx)).state;
    const found = { status: 200, value: [chess] };
    const none = { status: 200, value: [] };

    // the groups are not read, or the read throws: nothing is written
    stubGroups.resolves(error);
    chai.expect(await getState({})).to.equal('failed');
    stubGroups.rejects(new Error('Failed'));
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(await getState(someGroups)).to.equal('failed');
    chai.expect(getCalls()).to.deep.equal([0, 0, 0]);

    // all the groups: the students are not updated, then the ones with other groups are not read
    stubGroups.resolves(found);
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(getCalls()).to.deep.equal([1, 0, 0]);
    stubGroups.resolves(none);
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(getCalls()).to.deep.equal([1, 0, 1]);

    // some groups: the students are not updated, then the deleted group stays
    stubByIDs.resolves(found);
    chai.expect(await getState(someGroups)).to.equal('failed');
    chai.expect(getCalls()).to.deep.equal([2, 0, 1]);
    stubPut.resolves({ status: 200, value: 0 });
    chai.expect(await getState(someGroups)).to.equal('failed');
    chai.expect(getCalls()).to.deep.equal([3, 1, 1]);
  }).timeout(10000);
});
