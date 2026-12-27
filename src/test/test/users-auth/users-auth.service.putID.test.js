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
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');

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
   * putID with success
   */
  it('should putID with success', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword,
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
        value: { ...testUser, id: objInfo.id },
      };
    });

    let stubUserDetails = sinon.stub(UsersRest, 'putEmail').callsFake((objID, objInfo) => {
      console.log(`\nUsersRest.putEmail called ${JSON.stringify(objID, null, 2)}\n`);
      return { status: 200, value: { id: objID } };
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
          name: putReq.username,
          oldUsername: testUser.id,
          type: UsersAuthConstants.Type,
        },
      ]);
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putID(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubUserDetails.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersAuthRest.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        userID: testUser.userID,
        username: putReq.username,
        type: testUser.type,
      },
    });
  }).timeout(10000);

  /**
   * putID fail validation
   */
  it('should putID fail validation', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword,
      other: 1,
    };

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putID(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "other" is not allowed');
  }).timeout(10000);

  /**
   * putID fail same username (email)
   */
  it('should putID fail same username (email)', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id,
      password: testUser._test_data.origPassword,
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
    let res = await UsersAuthService.putID(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(0);
    chai.expect(res).to.deep.equal({
      status: 400,
      error: {
        message: 'New username is the same as current one',
        error: new Error('New username is the same as current one'),
      },
    });
  }).timeout(10000);

  /**
   * putID fail get
   */
  it('should putID fail get', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword,
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putID(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: { message: 'Test error message', error: new Error('Test error') },
    });
  }).timeout(10000);

  /**
   * putID fail wrong old password
   */
  it('should putID fail wrong old password', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword + '1',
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
    let res = await UsersAuthService.putID(putReq, _ctx);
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
   * putID fail put
   */
  it('should putID fail put', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword,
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
    let res = await UsersAuthService.putID(putReq, _ctx);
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
   * putID fail users details putEmail
   */
  it('should putID fail users details putEmail', async () => {
    const testUsers = _.cloneDeep(TestConstants.UsersAuth);
    const testUser = testUsers[0];

    const putReq = {
      username: testUser.id + '1',
      password: testUser._test_data.origPassword,
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.getOne called ${JSON.stringify(objID, null, 2)}`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'put').callsFake((config, objID, putInfo) => {
      console.log(`\nDbOpsUtils.put called ${JSON.stringify({ objID, putInfo }, null, 2)}`);
      return { status: 200, value: { ...testUser } };
    });

    let stubUserDetails = sinon.stub(UsersRest, 'putEmail').callsFake((objID, objInfo) => {
      console.log(`\nUsersRest.putEmail called ${JSON.stringify({ objID, objInfo }, null, 2)}\n`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
    });

    // call
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
    let res = await UsersAuthService.putID(putReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(2);
    chai.expect(stubBase.callCount).to.equal(2);
    chai.expect(stubUserDetails.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: { message: 'Test error message', error: new Error('Test error') },
    });
  }).timeout(10000);

  /**
   * the email is changed only while the password that was given is the one of the account; a new email that is already
   * used keeps its own reason
   */
  it('should putID fail when the password was changed meanwhile, or the new email is used', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth)[0];
    const putReq = { username: 'new.email@testdomain.test', password: testUser._test_data.origPassword };
    const isUsed = '"id" is already used';
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;

    // the account after the refused write: another password (another salt), or the same one
    const cases = [
      { salt: 'another salt', message: 'The current password is not correct' },
      { salt: testUser.salt, message: isUsed },
    ];
    for (const { salt, message } of cases) {
      const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
      stubGetOne.onFirstCall().returns({ status: 200, value: { ...testUser } });
      stubGetOne.onSecondCall().returns({ status: 200, value: { id: testUser.id, salt } });
      const stubPut = sinon.stub(DbOpsUtils, 'put').returns({ status: 409, error: { message: isUsed } });

      // call
      const res = await UsersAuthService.putID(putReq, _ctx);

      // check
      chai.expect(stubPut.firstCall.args[5]).to.deep.equal({ filter: { salt: testUser.salt } });
      chai.expect(res.status).to.equal(409);
      chai.expect(res.error.message).to.equal(message);
      stubGetOne.restore();
      stubPut.restore();
    }
  }).timeout(10000);
});
