const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../../core/utils/rest-api.utils.js');

const TestConstants = require('../../test-constants.js');
const ProfessorsService = require('../../../services/professors/professors.service.js');
const RolesPermissions = require('../../../services/roles.permissions.js');
const Config = require('../../../services/config.roles.permissions.json');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');

describe('Professors Service', function () {
  const tenantID = _.cloneDeep(TestConstants.Schools[0].id);
  const _ctx = { reqID: 'testReq', tenantID, lang: 'en', service: 'Professors' };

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
    const testProfessors = _.cloneDeep(TestConstants.Professors);

    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 200,
      value: { filter: {}, projection: { _id: 0 }, limit: 0, skip: 0 },
    });

    let stubBaseGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return {
        status: 200,
        value: [...testProfessors],
      };
    });

    let stubBaseGetAllCount = sinon.stub(DbOpsUtils, 'getAllCount').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAllCount called\n`);
      return {
        status: 200,
        value: testProfessors.length,
      };
    });

    // call
    let res = await ProfessorsService.getAllForReq({ query: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBuild.callCount).to.equal(1);
    chai.expect(stubBaseGetAll.callCount).to.equal(1);
    chai.expect(stubBaseGetAllCount.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        data: [...testProfessors],
        meta: {
          count: testProfessors.length,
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
    let res = await ProfessorsService.getAllForReq({ query: {} }, { ..._ctx, tenantID: undefined });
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
    let res = await ProfessorsService.getAllForReq({ query: {} }, _ctx);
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
    let res = await ProfessorsService.getAllForReq({ query: {} }, { ..._ctx });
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
    const testProfessors = _.cloneDeep(TestConstants.Professors);

    // stub
    let stubBuild = sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 200,
      value: { filter: {}, projection: { _id: 0 }, limit: 0, skip: 0 },
    });

    let stubBaseGetAll = sinon.stub(DbOpsUtils, 'getAll').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return { status: 200, value: [...testProfessors] };
    });

    let stubBaseGetAllCount = sinon.stub(DbOpsUtils, 'getAllCount').callsFake((config, filter) => {
      console.log(`\nDbOpsUtils.getAllCount called\n`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await ProfessorsService.getAllForReq({ query: {} }, _ctx);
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
   * the list of a student has only the professors of its schedules (RolesPermissions), with its count; a professor has all
   * the professors; a failure to read the schedules is returned
   */
  it('should getAllForReq only what the student or the professor sees', async () => {
    // stub
    const getPerson = (id) => ({ id, user: { name: id, email: `${id}@testdomain.test` } });
    const schedule = { id: 's1', students: [{ id: 'user1' }] };
    const stubSchedules = sinon.stub(SchedulesRest, 'getAll').resolves({ status: 200, value: [schedule] });
    const stubGetAll = sinon
      .stub(DbOpsUtils, 'getAll')
      .callsFake(async () => ({ status: 200, value: [getPerson('user1'), getPerson('user2')] }));
    const stubCount = sinon.stub(DbOpsUtils, 'getAllCount').resolves({ status: 200, value: 1 });

    // call
    const ctx = { ..._ctx, userID: 'user1', roles: ['student'] };
    const res = await ProfessorsService.getAllForReq({ query: {} }, ctx);

    // check: the list and its count, with the emails
    const seen = { $or: [{ 'schedules.id': { $in: ['s1'] } }, { 'schedules.id': { $in: [] } }] };
    chai.expect(stubGetAll.firstCall.args[1].filter.$and[1]).to.deep.equal(seen);
    chai.expect(stubCount.firstCall.args[1].filter.$and[1]).to.deep.equal(seen);
    chai.expect(res.value.data).to.deep.equal([getPerson('user1'), getPerson('user2')]);

    // case: a professor sees all of them, with the emails
    stubSchedules.resetHistory();
    const resAll = await ProfessorsService.getAllForReq({ query: {} }, { ...ctx, roles: ['professor'] });
    chai.expect(stubGetAll.lastCall.args[1].filter).to.deep.equal({ id: { $exists: true } });
    chai.expect(resAll.value.data).to.deep.equal([getPerson('user1'), getPerson('user2')]);
    chai.expect(stubSchedules.callCount).to.equal(0);

    // case: a role that does not see the emails
    const permission = { show: 'all', hideFields: ['user.email'] };
    sinon.stub(Config.roles, 'student').value({ professors: permission });
    const resEmails = await ProfessorsService.getAllForReq({ query: {} }, ctx);
    const other = { id: 'user2', user: { name: 'user2' } };
    chai.expect(resEmails.value.data).to.deep.equal([getPerson('user1'), other]);

    // case: what it does not see can not be decided
    const stubHide = sinon.stub(RolesPermissions, 'hide').resolves({ status: 500, error: { message: 'failure' } });
    chai.expect((await ProfessorsService.getAllForReq({ query: {} }, ctx)).status).to.equal(500);
    stubHide.restore();

    // case: the schedules can not be read
    permission.show = { 'schedules.students': 'contains-current-user' };
    stubSchedules.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await ProfessorsService.getAllForReq({ query: {} }, ctx)).status).to.equal(500);
  }).timeout(10000);
});
