const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RolesPermissions = require('../../../services/roles.permissions.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');

/**
 * what a student sees of the schedules (RolesPermissions): the list and the details of the ones where it is a student, without
 * the emails of the professors and of the other students; a failure to read what it sees is returned
 */
describe('Schedules Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1', roles: ['student'] };
  const seen = { $or: [{ 'students.id': 'user1' }, { 'groups.students.id': 'user1' }] };
  const getObj = () => ({
    id: 's1',
    name: 'Name',
    professors: [{ id: 'user3', user: { name: 'User 3', email: 'user3@testdomain.test' } }],
    students: [
      { id: 'user1', user: { name: 'User 1', email: 'user1@testdomain.test' } },
      { id: 'user2', user: { name: 'User 2', email: 'user2@testdomain.test' } },
    ],
  });
  const itself = { id: 'user1', user: { name: 'User 1', email: 'user1@testdomain.test' } };
  const other = { id: 'user2', user: { name: 'User 2' } }; // without its email
  const professors = [{ id: 'user3', user: { name: 'User 3' } }]; // without their emails

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * the list and its count: the ones where it is a student (a filter, nothing else is read), the other students by the
   * setting of the school, without their emails
   */
  it('should getAllForReq only the schedules of the student', async () => {
    // stub
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake(async () => ({ status: 200, value: [getObj()] }));
    const stubCount = sinon.stub(DbOpsUtils, 'getAllCount').resolves({ status: 200, value: 1 });
    const stubSettings = sinon
      .stub(SchoolsRest, 'getSettings')
      .resolves({ status: 200, value: { classmates: 'show' } });

    // call
    const res = await SchedulesService.getAllForReq({ query: {} }, { ..._ctx });

    // check
    chai.expect(stubGetAll.callCount).to.equal(1);
    chai.expect(stubGetAll.firstCall.args[1].filter.$and[1]).to.deep.equal(seen);
    chai.expect(stubCount.firstCall.args[1].filter.$and[1]).to.deep.equal(seen);
    chai.expect(res.value.data).to.deep.equal([{ id: 's1', name: 'Name', professors, students: [itself, other] }]);

    // case: the setting hides the other students
    stubSettings.resolves({ status: 200, value: { classmates: 'hide' } });
    const resHide = await SchedulesService.getAllForReq({ query: {} }, { ..._ctx });
    chai.expect(resHide.value.data).to.deep.equal([{ id: 's1', name: 'Name', professors, students: [itself] }]);

    // case: the setting can not be read
    stubSettings.resolves({ status: 500, error: { message: 'Database failure' } });
    const resFailed = await SchedulesService.getAllForReq({ query: {} }, { ..._ctx });
    chai.expect(resFailed.status).to.equal(500);

    // case: a search and a sort by the students are refused, nothing is read
    stubGetAll.resetHistory();
    for (const query of [{ sort: 'students.user.email' }, { 'students.user.name': '/a/i' }]) {
      const resRefused = await SchedulesService.getAllForReq({ query }, { ..._ctx });
      chai.expect(resRefused.status).to.equal(400);
    }
    chai.expect(stubGetAll.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the details: only one where it is a student (another one: 404, as one that does not exist), read once by its id with
   * all its fields (the cache can have it), then only the fields of the answer
   */
  it('should getOneForReq only one of the student', async () => {
    // stub
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').callsFake(async () => ({ status: 200, value: getObj() }));
    const stubSettings = sinon
      .stub(SchoolsRest, 'getSettings')
      .resolves({ status: 200, value: { classmates: 'show' } });

    // call
    const res = await SchedulesService.getOneForReq('s1', { _id: 0, students: 1 }, { ..._ctx });

    // check: one read, by its id
    chai.expect(res).to.deep.equal({ status: 200, value: { students: [itself, other] } });
    chai.expect(stubGetAll.callCount).to.equal(0);
    chai.expect(stubGetOne.callCount).to.equal(1);
    chai.expect(stubGetOne.firstCall.args.slice(1, 3)).to.deep.equal(['s1', {}]);

    // case: without the students in the answer: it is still one of its schedules
    const resName = await SchedulesService.getOneForReq('s1', { _id: 0, name: 1 }, { ..._ctx });
    chai.expect(resName.value).to.deep.equal({ name: 'Name' });

    // case: one where it is not a student, and one that does not exist: the same answer
    const notStudent = { ...getObj(), students: [{ id: 'user2' }] };
    for (const answer of [
      { status: 200, value: notStudent },
      { status: 404, error: { message: 'Not found s1' } },
    ]) {
      stubGetOne.callsFake(async () => answer);
      const resOther = await SchedulesService.getOneForReq('s1', null, { ..._ctx });
      chai.expect(resOther.status).to.equal(404);
      chai.expect(resOther.error.message).to.equal('Not found');
    }

    // case: the setting can not be read, the read fails
    stubSettings.resolves({ status: 500, error: { message: 'Database failure' } });
    stubGetOne.callsFake(async () => ({ status: 200, value: getObj() }));
    chai.expect((await SchedulesService.getOneForReq('s1', null, { ..._ctx })).status).to.equal(500);
    stubGetOne.callsFake(async () => ({ status: 503, error: { message: 'Database failure' } }));
    chai.expect((await SchedulesService.getOneForReq('s1', null, { ..._ctx })).status).to.equal(503);

    // case: what it sees can not be read
    stubGetOne.callsFake(async () => ({ status: 200, value: getObj() }));
    sinon.stub(RolesPermissions, 'isAllowed').resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await SchedulesService.getOneForReq('s1', null, { ..._ctx })).status).to.equal(500);
  }).timeout(10000);

  /**
   * the details of an admin and of a call of a service are not restricted
   */
  it('should getOneForReq any of them for an admin', async () => {
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').callsFake(async () => ({ status: 200, value: getObj() }));
    for (const roles of [['admin'], undefined]) {
      const res = await SchedulesService.getOneForReq('s1', { students: 1 }, { ..._ctx, roles });
      chai.expect(res).to.deep.equal({ status: 200, value: getObj() });
      chai.expect(stubGetOne.lastCall.args.slice(1, 3)).to.deep.equal(['s1', { students: 1 }]);
    }
  }).timeout(10000);
});
