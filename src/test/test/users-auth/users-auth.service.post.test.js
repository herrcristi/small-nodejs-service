const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Users Auth Service', function () {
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
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const postReq = {
      username: testUser.id,
      password: testUser._test_data.origPassword + 'aA1!',
      userID: testUser.userID,
    };

    // stub
    let stubBase = sinon.stub(DbOpsUtils, 'post').callsFake((config, postObj) => {
      console.log(`\nDbOpsUtils.post called with ${JSON.stringify(postObj, null, 2)}`);
      return {
        status: 201,
        value: { ...postObj, id: testUser.id },
      };
    });

    let stubUsersAuthRest = sinon.stub(UsersAuthRest, 'raiseNotification').callsFake(() => {
      console.log(`\nUsersAuthRest raiseNotification called`);
    });

    let stubEvents = sinon.stub(EventsRest, 'raiseEventForObject');

    // call
    let res = await UsersAuthService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubUsersAuthRest.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        userID: testUser.userID,
        username: testUser.id,
        type: testUser.type,
      },
    });
  }).timeout(10000);

  /**
   * post fail validation
   */
  it('should post fail validation', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const postReq = {
      username: testUser.id,
      password: testUser._test_data.origPassword + 'aA1!',
      userID: testUser.userID,
      something: 1,
    };

    // call
    let res = await UsersAuthService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "something" is not allowed');
  }).timeout(10000);

  /**
   * post fail post
   */
  it('should post fail post', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const postReq = {
      username: testUser.id,
      password: testUser._test_data.origPassword + 'aA1!',
      userID: testUser.userID,
    };

    // stub
    let stubBase = sinon.stub(DbOpsUtils, 'post').callsFake((config, postObj) => {
      console.log(`\nDbOpsUtils.post called`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersAuthService.post(postReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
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
   * two invites of the same new email at the same time: both create the auth record of the user, the second one finds the
   * record of the first one; it is not a failure (the invite would delete the user), and it is told only once
   */
  it('should post accept the auth record that this user has already', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth)[0];
    const postReq = { username: testUser.id, password: 'Password1!', userID: testUser.userID };

    // stub: the record exists already
    sinon.stub(DbOpsUtils, 'post').returns({ status: 409, error: { message: '"id" is already used' } });
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubEvent = sinon.stub(EventsRest, 'raiseEventForObject');
    const stubNotification = sinon.stub(UsersAuthRest, 'raiseNotification');

    // case: it is the one of this user
    stubGetOne.returns({ status: 200, value: { id: testUser.id, userID: testUser.userID } });
    const res = await UsersAuthService.post({ ...postReq }, _ctx);
    const value = { userID: testUser.userID, username: testUser.id, type: 'user-auth' };
    chai.expect(res).to.deep.equal({ status: 200, value });
    chai.expect(stubGetOne.firstCall.args[4]).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });

    // case: it is the one of another user: a conflict
    stubGetOne.returns({ status: 200, value: { id: testUser.id, userID: 'another user' } });
    const resOther = await UsersAuthService.post({ ...postReq }, _ctx);
    chai.expect(resOther.status).to.equal(409);

    // check: nothing told again
    chai.expect(stubEvent.callCount).to.equal(0);
    chai.expect(stubNotification.callCount).to.equal(0);
  }).timeout(10000);
});
