const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../../core/utils/rest-api.utils.js');

const TestConstants = require('../../test-constants.js');
const StudentsService = require('../../../services/students/students.service.js');
const RolesPermissions = require('../../../services/roles.permissions.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');

describe('Students Service', function () {
  const tenantID = _.cloneDeep(TestConstants.Schools[0].id);
  const _ctx = { reqID: 'testReq', tenantID, lang: 'en', service: 'Students' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * getAllForReq with success
   */
  it('should getAllForReq with success', async () => {
    const testStudents = _.cloneDeep(TestConstants.Students);

    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 200,
      value: { filter: {}, projection: { _id: 0 }, limit: 0, skip: 0 },
    });

    let stubBaseGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return {
        status: 200,
        value: [...testStudents],
      };
    });

    let stubBaseGetAllCount = sinon.stub(DbOpsUtils, 'getAllCount').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAllCount called\n`);
      return {
        status: 200,
        value: testStudents.length,
      };
    });

    // call
    let res = await StudentsService.getAllForReq({ query: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBuild.callCount).to.equal(1);
    chai.expect(stubBaseGetAll.callCount).to.equal(1);
    chai.expect(stubBaseGetAllCount.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        data: [...testStudents],
        meta: {
          count: testStudents.length,
          moreThanCount: false,
          limit: 0,
          skip: 0,
          sort: undefined,
        },
      },
    });
  }).timeout(10000);

  /**
   * getAllForReq failed no tenant
   */
  it('should getAllForReq failed tenant', async () => {
    // call
    let res = await StudentsService.getAllForReq({ query: {} }, { ..._ctx, tenantID: undefined });
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.include('Missing tenant');
  }).timeout(10000);

  /**
   * getAllForReq failed buildFilterFromReq
   */
  it('should getAllForReq failed buildFilterFromReq', async () => {
    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 400,
      error: { message: 'Test error message', error: new Error('Test error').toString() },
    });

    // call
    let res = await StudentsService.getAllForReq({ query: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBuild.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 400,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * getAllForReq failed getAll
   */
  it('should getAllForReq failed getAll', async () => {
    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 200,
      value: { filter: {}, projection: { _id: 0 }, limit: 0, skip: 0 },
    });

    let stubBaseGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await StudentsService.getAllForReq({ query: {} }, { ..._ctx });
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBuild.callCount).to.equal(1);
    chai.expect(stubBaseGetAll.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * getAllForReq failed getAllCount
   */
  it('should getAllForReq failed getAllCount', async () => {
    const testStudents = _.cloneDeep(TestConstants.Students);

    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 200,
      value: { filter: {}, projection: { _id: 0 }, limit: 0, skip: 0 },
    });

    let stubBaseGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return { status: 200, value: [...testStudents] };
    });

    let stubBaseGetAllCount = sinon.stub(DbOpsUtils, 'getAllCount').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAllCount called\n`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await StudentsService.getAllForReq({ query: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBuild.callCount).to.equal(1);
    chai.expect(stubBaseGetAll.callCount).to.equal(1);
    chai.expect(stubBaseGetAllCount.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * the list of a student has only itself (RolesPermissions: a filter, nothing else is read), with its count; a professor
   * has the students of its schedules, with their emails
   */
  it('should getAllForReq only what the student or the professor sees', async () => {
    // stub
    const getPerson = (id) => ({ id, user: { name: id, email: `${id}@testdomain.test` } });
    const stubGetAll = sinon
      .stub(DbOpsUtils, 'getAll')
      .callsFake(async () => ({ status: 200, value: [getPerson('user1'), getPerson('user2')] }));
    const stubCount = sinon.stub(DbOpsUtils, 'getAllCount').resolves({ status: 200, value: 1 });
    const schedule = { id: 'schedule1', groups: [{ id: 'group1' }] };
    const stubSchedules = sinon.stub(SchedulesRest, 'getAll').resolves({ status: 200, value: [schedule] });

    // call
    const ctx = { ..._ctx, userID: 'user1', roles: ['student'] };
    const res = await StudentsService.getAllForReq({ query: {} }, ctx);

    // check: the list and its count
    chai.expect(res.status).to.equal(200);
    chai.expect(stubGetAll.callCount).to.equal(1);
    chai.expect(stubGetAll.firstCall.args[1].filter.$and[1]).to.deep.equal({ $or: [{ id: 'user1' }] });
    chai.expect(stubCount.firstCall.args[1].filter.$and[1]).to.deep.equal({ $or: [{ id: 'user1' }] });
    chai.expect(stubSchedules.callCount).to.equal(0);

    // case: a professor, the students of its schedules (they have the schedule, or one of its groups), with their emails
    const resProfessor = await StudentsService.getAllForReq({ query: {} }, { ...ctx, roles: ['professor'] });
    const ofSchedules = { $or: [{ 'schedules.id': { $in: ['schedule1'] } }, { 'groups.id': { $in: ['group1'] } }] };
    chai.expect(stubGetAll.lastCall.args[1].filter.$and[1]).to.deep.equal(ofSchedules);
    chai.expect(resProfessor.value.data).to.deep.equal([getPerson('user1'), getPerson('user2')]);

    // case: its schedules can not be read
    stubSchedules.resolves({ status: 500, error: { message: 'Database failure' } });
    chai
      .expect((await StudentsService.getAllForReq({ query: {} }, { ...ctx, roles: ['professor'] })).status)
      .to.equal(500);

    // case: what it does not see can not be decided
    sinon
      .stub(RolesPermissions, 'filterAllowedValues')
      .resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await StudentsService.getAllForReq({ query: {} }, ctx)).status).to.equal(500);
  }).timeout(10000);
});
