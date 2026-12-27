const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const NotificationsUtils = require('../../../core/utils/base-service.notifications.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');
const UsersLocalAuthService = require('../../../services/users-auth/users-local-auth.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Users Auth Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  before(async function () {});

  beforeEach(async function () {
    // the sessions and the emailed links (their own collection): a new one, and all the ones of the user ended
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const link = { id: 'session-hash1', secret: 'secret1', expiresAt };
    sinon.stub(UsersAuthSessionsService, 'create').resolves({ status: 201, value: link });
    sinon.stub(UsersAuthSessionsService, 'endAll').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * putPassword with success
   */
  it('should putPassword with success', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'put').callsFake((config, objID, objInfo) => {
      console.log(`\nDbOpsUtils.put called ${JSON.stringify({ objID, objInfo }, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').callsFake(() => {
      console.log(`\nEventsRest.raiseEventForObject called`);
    });

    let stubUsersAuthRest = sinon.stub(UsersAuthRest, 'raiseNotification').callsFake((notificationType, objs) => {
      console.log(`\nUsersAuthRest raiseNotification called`);
      console.log(`\nNotificationType: ${JSON.stringify(notificationType, null, 2)}`);
      console.log(`\nNotifications: ${JSON.stringify(objs, null, 2)}`);

      chai.expect(notificationType).to.equal(NotificationsUtils.Constants.Notification.Modified);
      chai.expect(objs).to.deep.equal([
        {
          id: testUser.userID,
          name: testUser.id,
          type: UsersAuthConstants.Type,
        },
      ]);
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersAuthRest.callCount).to.equal(1);
    chai.expect({ ...res, token: undefined }).to.deep.equal({
      status: 200,
      value: {
        userID: testUser.userID,
        username: testUser.id,
        type: testUser.type,
      },
      token: undefined,
    });
    // the other sessions are ended: this session continues with a new token (set as the cookie)
    chai.expect(res.token).to.be.a('string').and.not.empty;
  }).timeout(10000);

  /**
   * putPassword fail validation
   */
  it('should putPassword fail validation', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      id: testUser.id,
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "id" is not allowed');
  }).timeout(10000);

  /**
   * putPassword fail same password
   */
  it('should putPassword fail same password', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      oldPassword: testUser._test_data.origPassword + 'aA1!',
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(0);
    chai.expect(res).to.deep.equal({
      status: 400,
      error: {
        message: 'New password is the same as old password',
        error: new Error('New password is the same as old password'),
      },
    });
  }).timeout(10000);

  /**
   * putPassword fail get
   */
  it('should putPassword fail get', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: { message: 'Test error message', error: new Error('Test error') },
    });
  }).timeout(10000);

  /**
   * putPassword fail wrong old password
   */
  it('should putPassword fail wrong old password', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      oldPassword: testUser._test_data.origPassword + '0',
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: 409 with the reason (the session is valid: not 401, which sends the UI to the login page)
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 409,
      error: {
        message: 'The current password is not correct',
        error: new Error('The current password is not correct'),
      },
    });
  }).timeout(10000);

  /**
   * putPassword fail put
   */
  it('should putPassword fail put', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'put').callsFake((config, objID, objInfo) => {
      console.log(`\nDbOpsUtils.put called ${JSON.stringify({ objID, objInfo }, null, 2)}`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putPassword(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: { message: 'Test error message', error: new Error('Test error') },
    });
  }).timeout(10000);

  /**
   * putPassword fails when the new session token can not be made
   */
  it('should putPassword fail to make the new session token', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth)[0];
    const putReq = {
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub: the account and the write; the new token fails
    sinon.stub(DbOpsUtils, 'getOne').returns({ status: 200, value: { ...testUser } });
    sinon.stub(DbOpsUtils, 'put').returns({ status: 200, value: { ...testUser } });
    sinon.stub(UsersLocalAuthService, 'getToken').returns({ status: 500, error: { message: 'Test error message' } });

    // call as the user
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    const res = await UsersAuthService.putPassword(putReq, _ctx);

    // check: the error is returned
    chai.expect(res.status).to.equal(500);
  }).timeout(10000);

  /**
   * two changes of the password at the same time: the second one is refused, its current password is not the one of the
   * account anymore
   */
  it('should putPassword fail when the password was changed meanwhile', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth)[0];
    const putReq = {
      oldPassword: testUser._test_data.origPassword,
      newPassword: testUser._test_data.origPassword + 'aA1!',
    };

    // stub: the account; the write does not match it anymore: it has another password (another salt)
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    stubGetOne.onFirstCall().returns({ status: 200, value: { ...testUser } });
    stubGetOne.onSecondCall().returns({ status: 200, value: { id: testUser.id, salt: 'another salt' } });
    const stubPut = sinon.stub(DbOpsUtils, 'put').returns({ status: 409, error: { message: 'Not changed' } });

    // call as the user
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    const res = await UsersAuthService.putPassword(putReq, _ctx);

    // check: written only with the salt of the password that was checked; refused as a wrong current password
    chai.expect(stubPut.firstCall.args[5]).to.deep.equal({ filter: { salt: testUser.salt } });
    chai.expect(res.status).to.equal(409);
    chai.expect(res.error.message).to.equal('The current password is not correct');
    chai.expect(res.token).to.equal(undefined);
  }).timeout(10000);
});
