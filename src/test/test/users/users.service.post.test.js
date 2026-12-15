const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersConstants = require('../../../services/users/users.constants.js');
const UsersService = require('../../../services/users/users.service.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');

describe('Users Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * post with success
   */
  it('should post with success', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const postReq = {
      email: testUser.email,
      name: testUser.name,
      schools: testUser.schools,
    };

    // stub
    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'post').callsFake((config, postObj) => {
      console.log(`\nDbOpsUtils.post called`);
      return {
        status: 201,
        value: { ...postObj, id: testUser.id },
      };
    });

    let stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').callsFake(() => {
      console.log(`\nEventsRest.raiseEventForObject called`);
    });

    let stubUsersRest = sinon.stub(UsersRest, 'raiseNotification').callsFake(() => {
      console.log(`\nUsersRest raiseNotification called`);
    });

    // call
    let res = await UsersService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersRest.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        id: testUser.id,
        name: testUser.name,
        type: testUser.type,
        status: UsersConstants.Status.Pending,
      },
    });
  }).timeout(10000);

  /**
   * post with success with defaults
   */
  it('should post with success with defaults', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const postReq = {
      email: testUser.email,
      schools: testUser.schools,
    };

    // stub
    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'post').callsFake((config, postObj) => {
      console.log(`\nDbOpsUtils.post called`);
      return {
        status: 201,
        value: { ...postObj, id: testUser.id },
      };
    });

    let stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').callsFake(() => {
      console.log(`\nEventsRest.raiseEventForObject called`);
    });

    let stubUsersRest = sinon.stub(UsersRest, 'raiseNotification').callsFake(() => {
      console.log(`\nUsersRest raiseNotification called`);
    });

    // call
    let res = await UsersService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersRest.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        id: testUser.id,
        name: testUser.email,
        type: testUser.type,
        status: UsersConstants.Status.Pending,
      },
    });
  }).timeout(10000);

  /**
   * post fail validation: the status is not given (a new user is pending)
   */
  it('should post fail validation', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const postReq = {
      ...testUser,
    };

    // call
    let res = await UsersService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "status" is not allowed');
  }).timeout(10000);

  /**
   * post fail references
   */
  it('should post fail references', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const postReq = {
      email: testUser.email,
      schools: testUser.schools,
    };

    // stub
    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * post fail post
   */
  it('should post fail post', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const postReq = {
      email: testUser.email,
      schools: testUser.schools,
    };

    // stub
    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'post').callsFake((config, postObj) => {
      console.log(`\nDbOpsUtils.post called`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * the schools of the memberships of a new user, read again after the write: a school disabled between its read and
   * the write is applied to the memberships
   */
  it('should post and apply a change of a school made while it was written', async () => {
    // stub: A read active (modifiedCount 1), disabled meanwhile (2)
    const schoolRead = { name: 'North', type: 'school', status: 'active', createdTimestamp: 't1', modifiedCount: 1 };
    const schoolNow = { id: 'A', ...schoolRead, status: 'disabled', modifiedCount: 2 };
    sinon.stub(ReferencesUtils, 'populateReferences').callsFake((config, objInfo) => {
      objInfo.schools = objInfo.schools.map((school) => ({ ...school, ...schoolRead }));
      return { status: 200, value: true };
    });
    sinon
      .stub(DbOpsUtils, 'post')
      .callsFake((config, postObj) => ({ status: 201, value: { ...postObj, id: 'user1' } }));
    sinon.stub(EventsRest, 'raiseEventForObject').resolves();
    sinon.stub(UsersRest, 'raiseNotification').resolves();
    sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [schoolNow] });
    const stubUpdate = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .resolves({ status: 200, value: true, ids: ['user1'] });

    // call
    const postReq = { email: 'jane@testdomain.test', schools: [{ id: 'A', roles: ['student'] }] };
    const res = await UsersService.post(postReq, _ctx);

    // check
    chai.expect(res.status).to.equal(201);
    chai.expect(stubUpdate.callCount).to.equal(1);
    chai.expect(stubUpdate.firstCall.args[2]).to.deep.equal(schoolNow);
  }).timeout(10000);
});
