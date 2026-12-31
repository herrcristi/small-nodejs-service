const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const ResyncRest = require('../../../services/rest/resync.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const GroupsConstants = require('../../../services/groups/groups.constants.js');
const GroupsReferencesService = require('../../../services/groups/groups.references.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the students of the groups, and of the students that keep the schedules of the changed groups: how its
 * work ends; what it updates is tested with the database (functional.resync.test.js)
 */
describe('Resync Groups', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
  const none = { status: 200, value: [] };
  const keepModifiedCount = { keepModifiedCount: true };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
  const chunkSize = GroupsConstants.ResyncStudentsChunkSize;

  const resync = async (info, putJob) => await TestsUtils.resync(GroupsReferencesService, info, _ctx, putJob);
  const getInfo = (referenceIDs, previousIDs) => ({ referenceServiceName: 'students', referenceIDs, previousIDs });
  const getStudents = (count) => Array.from({ length: count }, (_, i) => ({ id: `student${i}`, modifiedCount: i }));
  const getIDs = (objs) => objs.map(({ id }) => id);

  // the groups given to the resync service, for their students
  const getStarted = () =>
    ResyncRest.startResync.args.map(([serviceName, subscribers, groups]) => [
      serviceName,
      subscribers.map((subscriber) => subscriber.serviceName),
      getIDs(groups),
    ]);

  before(async function () {});

  beforeEach(async function () {
    // the school has no schedules (resync.schedules.test.js)
    sinon.stub(SchedulesRest, 'enumAll').resolves(none);
    sinon.stub(SchedulesRest, 'getAllByIDs').resolves(none);

    sinon.stub(StudentsRest, 'getAllByIDs').resolves(none);
    sinon.stub(StudentsRest, 'getAll').resolves(none);
    sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    sinon.stub(DbOpsUtils, 'putManyReferences').resolves({ status: 200, value: 0, ids: [] });
    sinon.stub(DbOpsUtils, 'updateManyReferencesID').resolves({ status: 200, value: 1, ids: ['chess'] });
    sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1, ids: ['music'] });
    sinon.stub(ResyncRest, 'startResync').resolves([]);
    sinon.stub(GroupsRest, 'raiseNotification').resolves({ status: 200, value: true });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the groups: only the students that they have are read, each one once; no other service keeps the students of a
   * group, so nothing follows
   */
  it('should resync the students of all the groups', async () => {
    // stub: two reads of the groups; the students of the first one are more than a chunk, the second one has one of
    // them again, and a deleted one
    const students = getStudents(chunkSize + 1);
    const { enumAll, putManyReferences, deleteManyReferences } = DbOpsUtils;
    enumAll.onCall(0).resolves({ status: 200, value: [{ id: 'chess', students }] });
    enumAll.onCall(1).resolves({ status: 200, value: [{ id: 'music', students: [students[0], { id: 'deleted' }] }] });
    StudentsRest.getAllByIDs.callsFake(async (ids) => ({
      status: 200,
      value: students.filter(({ id }) => ids.includes(id)),
    }));
    putManyReferences.onCall(0).resolves({ status: 200, value: 10, ids: [] });
    putManyReferences.onCall(1).resolves({ status: 200, value: 2, ids: [] });

    // call
    const res = await resync({});
    chai.expect([res.state, res.count]).to.deep.equal(['success', 13]);

    // the groups are read some at a time, only with the ids of their students
    const [config, filter, , , options] = enumAll.firstCall.args;
    chai.expect(config.serviceName).to.equal('groups');
    chai.expect(filter).to.deep.equal({ filter: {}, projection: { _id: 0, id: 1, 'students.id': 1 } });
    chai.expect(options).to.deep.equal({ chunkSize: GroupsConstants.ResyncGroupsChunkSize, ...readPrimary });

    // the students are read by their ids, some at a time, on the primary
    const ids = getIDs(students);
    const readIDs = StudentsRest.getAllByIDs.args.map(([studentsIDs]) => studentsIDs);
    chai.expect(readIDs).to.deep.equal([ids.slice(0, chunkSize), ids.slice(chunkSize), ['deleted']]);
    chai.expect(StudentsRest.getAllByIDs.firstCall.args[3]).to.deep.equal(readPrimary);

    // the groups that have an older one are updated, in one call for each chunk; they keep their modifiedCount
    const [, ref, referencedStudents, , updateOptions] = putManyReferences.firstCall.args;
    chai.expect(ref.fieldName).to.equal('students[]');
    chai.expect(referencedStudents).to.deep.equal(students.slice(0, chunkSize).map((objInfo) => ({ objInfo })));
    chai.expect(updateOptions).to.equal(undefined);

    // they lose the deleted one
    chai.expect(deleteManyReferences.callCount).to.equal(1);
    const [, , deleted, , deleteOptions] = deleteManyReferences.firstCall.args;
    chai.expect([deleted, deleteOptions]).to.deep.equal([{ id: 'deleted' }, keepModifiedCount]);

    // nothing follows
    chai.expect(ResyncRest.startResync.callCount + GroupsRest.raiseNotification.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a student that got another id: the groups with the previous one get the new id, then its other fields, before the
   * ids that are not found are removed
   */
  it('should put the new id of a student', async () => {
    // stub: jane is found by her new id, and by the previous one
    const jane = { id: 'jane', user: { id: 'jane', name: 'Jane' }, modifiedCount: 5 };
    StudentsRest.getAllByIDs.resolves({ status: 200, value: [jane] });
    StudentsRest.getAll.resolves({ status: 200, value: [{ ...jane, previousID: 'old1' }] });

    // call
    const res = await resync(getInfo(['jane'], [{ id: 'jane', previousID: 'old1' }]));
    chai.expect([res.state, res.count]).to.deep.equal(['success', 1]); // the group that lost the previous id

    // check
    chai.expect(StudentsRest.getAllByIDs.firstCall.args[0]).to.deep.equal(['jane', 'old1']);
    const [query, , options] = StudentsRest.getAll.firstCall.args;
    const fields = 'id,name,type,status,user,createdTimestamp,modifiedCount,previousID';
    chai.expect(query).to.equal(`previousID=string(old1)&projection=${fields}`);
    chai.expect(options).to.deep.equal(readPrimary);
    const { putManyReferences, updateManyReferencesID, deleteManyReferences } = DbOpsUtils;
    const [, , previousID, newID, , idOptions] = updateManyReferencesID.firstCall.args;
    chai.expect([previousID, newID, idOptions]).to.deep.equal(['old1', 'jane', keepModifiedCount]);
    chai.expect(putManyReferences.lastCall.args[2]).to.deep.equal([{ objInfo: jane }]);
    sinon.assert.callOrder(updateManyReferencesID, putManyReferences, deleteManyReferences);

    // nothing changed
    StudentsRest.getAll.resetHistory();
    chai.expect((await resync(getInfo(['jane']))).count).to.equal(0);
    chai.expect(StudentsRest.getAll.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step
   */
  it('should stop when the job is cancelled', async () => {
    const students = getStudents(chunkSize + 1);

    // some students
    const resIDs = await resync(getInfo(getIDs(students)), () => cancelled);
    chai.expect([resIDs.state, StudentsRest.getAllByIDs.callCount]).to.deep.equal(['failed', 1]);

    // all of them: the schedules of the groups (SchedulesRest) are not read
    DbOpsUtils.enumAll.resolves({ status: 200, value: [{ id: 'chess', students }] });
    const res = await resync({}, () => cancelled);
    chai.expect([res.state, SchedulesRest.enumAll.callCount]).to.deep.equal(['failed', 0]);
  }).timeout(10000);

  /**
   * a call that fails, or throws, ends the work and the job; no student is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    const getState = async () => (await resync(getInfo(['jane', 'old1']))).state;
    const jane = { id: 'jane', modifiedCount: 5 };
    const { enumAll, putManyReferences, updateManyReferencesID, deleteManyReferences } = DbOpsUtils;

    // the students are not read, or the read throws: nothing is written
    StudentsRest.getAllByIDs.resolves(error);
    chai.expect(await getState()).to.equal('failed');
    StudentsRest.getAllByIDs.rejects(new Error('Failed'));
    chai.expect(await getState()).to.equal('failed');
    chai.expect([putManyReferences.callCount, deleteManyReferences.callCount]).to.deep.equal([0, 0]);

    // the groups are not updated
    StudentsRest.getAllByIDs.resolves({ status: 200, value: [jane] });
    putManyReferences.resolves(error);
    chai.expect(await getState()).to.equal('failed');

    // the ones with another id are not read, or the groups do not get it: the previous id is not removed
    putManyReferences.resolves({ status: 200, value: 1, ids: [] });
    StudentsRest.getAll.resolves(error);
    chai.expect(await getState()).to.equal('failed');
    StudentsRest.getAll.resolves({ status: 200, value: [{ ...jane, previousID: 'old1' }] });
    updateManyReferencesID.resolves(error);
    chai.expect(await getState()).to.equal('failed');
    chai.expect(deleteManyReferences.callCount).to.equal(0);

    // a deleted one is not removed
    StudentsRest.getAll.resolves(none);
    deleteManyReferences.resolves(error);
    chai.expect(await getState()).to.equal('failed');

    // the groups are not read: the schedules of the groups are still updated
    enumAll.resolves(error);
    chai.expect((await resync({})).state).to.equal('failed');
    chai.expect(SchedulesRest.enumAll.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the schedules of some groups changed: the resync service is asked to update their students, that keep the schedules of
   * their groups; also of the groups that lost a deleted schedule, and after a failure
   */
  it('should resync the students of the groups whose schedules changed', async () => {
    const { putManyReferences, deleteManyReferences } = DbOpsUtils;
    const algebra = { id: 'algebra', name: 'Algebra', modifiedCount: 2 };
    const someSchedules = { referenceServiceName: 'schedules', referenceIDs: ['algebra', 'deleted1', 'deleted2'] };

    // some schedules: chess and go have an older algebra, music lost a deleted one
    SchedulesRest.getAllByIDs.resolves({ status: 200, value: [{ ...algebra, groups: [{ id: 'chess' }] }] });
    putManyReferences.resolves({ status: 200, value: 2, ids: ['chess', 'go'] });
    chai.expect((await resync(someSchedules)).state).to.equal('success');
    chai.expect(getStarted()).to.deep.equal([
      ['groups', ['students'], ['chess', 'go']],
      ['groups', ['students'], ['music']],
    ]);

    // the students see that these groups changed
    const [, ref, referencedSchedules, , { increaseModifiedCount }] = putManyReferences.firstCall.args;
    chai.expect([ref.fieldName, increaseModifiedCount]).to.deep.equal(['schedules[]', true]);
    chai.expect(referencedSchedules).to.deep.equal([{ objInfo: algebra, targetsIDs: ['chess'] }]);
    chai.expect(deleteManyReferences.firstCall.args[4]).to.equal(undefined); // its modifiedCount is increased

    // all the schedules
    ResyncRest.startResync.resetHistory();
    SchedulesRest.enumAll.onFirstCall().resolves({ status: 200, value: [algebra] });
    chai.expect((await resync({})).state).to.equal('success');
    chai.expect(getStarted()).to.deep.equal([['groups', ['students'], ['chess', 'go']]]);

    // the second deleted schedule fails: the group that lost the first one still follows
    ResyncRest.startResync.resetHistory();
    putManyReferences.resolves({ status: 200, value: 0, ids: [] }); // no group has an older one
    deleteManyReferences.resetHistory();
    deleteManyReferences.onSecondCall().resolves(error);
    chai.expect((await resync(someSchedules)).state).to.equal('failed');
    chai.expect(getStarted()).to.deep.equal([['groups', ['students'], ['music']]]);

    // the resync service can not be called: the groups are right, the work has not failed
    deleteManyReferences.onSecondCall().resolves({ status: 200, value: 0, ids: [] });
    deleteManyReferences.resetHistory();
    ResyncRest.startResync.resolves([{ serviceName: 'students' }]);
    chai.expect((await resync(someSchedules)).state).to.equal('success');
  }).timeout(10000);
});
