const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RolesPermissions = require('../../../services/roles.permissions.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');

/**
 * what a student sees of the schedules (RolesPermissions): the list and the details of the ones where it is a student, without
 * the emails of the professors and of the other students; a failure to read what it sees is returned
 */
describe('Schedules Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1', roles: ['student'] };
  const seen = { $or: [{ 'students.id': 'user1' }, { 'groups.id': { $in: ['g1'] } }] };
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

  beforeEach(async function () {
    // the student is in a group
    sinon.stub(StudentsRest, 'getOne').resolves({ status: 200, value: { groups: [{ id: 'g1' }] } });
  });

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * the list and its count: the ones where it is added, or one of its groups is (its record is read for them), the other
   * students by the setting of the school, without their emails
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
    chai
      .expect(StudentsRest.getOne.args.map(([id, projection]) => [id, projection]))
      .to.deep.equal([['user1', { 'groups.id': 1 }]]);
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
   * the details: read as the list, so only one where it is a student (another one: 404, as one that does not exist)
   */
  it('should getOneForReq only one of the student', async () => {
    // stub
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake(async () => ({ status: 200, value: [getObj()] }));
    const stubSettings = sinon
      .stub(SchoolsRest, 'getSettings')
      .resolves({ status: 200, value: { classmates: 'show' } });

    // call
    const res = await SchedulesService.getOneForReq('s1', { students: 1 }, { ..._ctx });

    // check: one read of the schedules
    const value = { id: 's1', name: 'Name', professors, students: [itself, other] };
    chai.expect(res).to.deep.equal({ status: 200, value });
    chai.expect(stubGetAll.callCount).to.equal(1);
    chai
      .expect(stubGetAll.firstCall.args[1])
      .to.deep.equal({ filter: { $and: [{ id: 's1' }, seen] }, projection: { students: 1 }, limit: 1 });

    // case: the setting can not be read, the read fails, one where it is not a student
    stubSettings.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await SchedulesService.getOneForReq('s1', null, { ..._ctx })).status).to.equal(500);
    stubGetAll.callsFake(async () => ({ status: 503, error: { message: 'Database failure' } }));
    chai.expect((await SchedulesService.getOneForReq('s1', null, { ..._ctx })).status).to.equal(503);
    stubGetAll.callsFake(async () => ({ status: 200, value: [] }));
    const resOther = await SchedulesService.getOneForReq('s1', null, { ..._ctx });
    chai.expect(resOther.status).to.equal(404);
    chai.expect(resOther.error.message).to.equal('Not found');

    // case: what it sees can not be read
    sinon.stub(RolesPermissions, 'restrict').resolves({ status: 500, error: { message: 'Database failure' } });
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
