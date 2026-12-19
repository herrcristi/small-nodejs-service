const _ = require('lodash');
const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');

describe('Users Auth Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };

  // the current password of the current user (the login record of TestConstants.UsersAuth[0])
  const deleteReq = { password: TestConstants.UsersAuth[0]._test_data.origPassword };

  before(async function () {});

  beforeEach(async function () {
    // the current user
    const testUser = TestConstants.UsersAuth[0];
    _ctx.userID = testUser.userID;
    _ctx.username = testUser.id;
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * delete the account: the current password is checked, then the user (deleted, it can not log in), its login, its
   * sessions, the event and the notification
   */
  it('should delete with success', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth[0]);

    // stub: the login record of the user (its password), the user is deleted, the login is removed, the sessions are
    // ended
    const stubCheck = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...testUser } });
    const stubAccount = sinon.stub(UsersRest, 'delete').resolves({ status: 200, value: { id: testUser.userID } });
    const stubLogin = sinon.stub(DbOpsUtils, 'delete').resolves({ status: 200, value: { ...testUser } });
    const stubEndAll = sinon.stub(UsersAuthSessionsService, 'endAll').resolves({ status: 200, value: 1 });
    const stubEvents = sinon.stub(EventsRest, 'raiseEventForObject');
    const stubNotification = sinon.stub(UsersAuthRest, 'raiseNotification');

    // call
    const res = await UsersAuthService.delete(deleteReq, _ctx);

    // check: in this order, for the current user (the password of its own login)
    chai.expect(stubCheck.firstCall.args[1]).to.equal(testUser.id);
    chai.expect(stubCheck.calledBefore(stubAccount)).to.equal(true);
    chai.expect(stubAccount.firstCall.args[0]).to.equal(testUser.userID);
    chai.expect(stubLogin.firstCall.args[1]).to.equal(testUser.id);
    chai.expect(stubAccount.calledBefore(stubLogin)).to.equal(true);
    chai.expect(stubEndAll.firstCall.args[0]).to.equal(testUser.userID);
    chai.expect(stubEvents.callCount).to.equal(1);
    chai.expect(stubNotification.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: { userID: testUser.userID, username: testUser.id, type: testUser.type },
    });
  }).timeout(10000);

  /**
   * the current password is required: none, an empty one, another key -> 400, nothing is read or deleted
   */
  it('should delete fail without the current password', async () => {
    // stub
    const stubCheck = sinon.stub(DbOpsUtils, 'getOne');
    const stubAccount = sinon.stub(UsersRest, 'delete');

    // call: the cases
    for (const objInfo of [{}, { password: '' }, { oldPassword: deleteReq.password }, undefined]) {
      const res = await UsersAuthService.delete(objInfo, _ctx);
      chai.expect(res.status).to.equal(400);
    }

    // check: nothing read, nothing deleted
    chai.expect(stubCheck.callCount).to.equal(0);
    chai.expect(stubAccount.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a wrong current password (a session left open on another computer): 409 with the reason (the session is valid:
   * not 401, which sends the UI to the login page), nothing is deleted
   */
  it('should delete fail with a wrong current password', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth[0]);

    // stub: the login record of the user
    const stubCheck = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...testUser } });
    const stubAccount = sinon.stub(UsersRest, 'delete');
    const stubLogin = sinon.stub(DbOpsUtils, 'delete');
    const stubEndAll = sinon.stub(UsersAuthSessionsService, 'endAll');

    // call
    const res = await UsersAuthService.delete({ password: `${deleteReq.password}1` }, _ctx);

    // check: refused, nothing deleted
    chai.expect(stubCheck.callCount).to.equal(1);
    chai.expect(res.status).to.equal(409);
    chai.expect(res.error.message).to.equal('The current password is not correct');
    chai.expect(stubAccount.callCount).to.equal(0);
    chai.expect(stubLogin.callCount).to.equal(0);
    chai.expect(stubEndAll.callCount).to.equal(0);

    // case: the login record can not be read: the error, nothing deleted
    stubCheck.resolves(fail);
    const resFail = await UsersAuthService.delete(deleteReq, _ctx);
    chai.expect(resFail).to.deep.equal(fail);
    chai.expect(stubAccount.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the user can not be deleted: the error, the login is kept
   */
  it('should delete fail when the account can not be deleted', async () => {
    // stub: the right password; the user can not be deleted
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...TestConstants.UsersAuth[0] } });
    sinon.stub(UsersRest, 'delete').resolves(fail);
    const stubLogin = sinon.stub(DbOpsUtils, 'delete');

    // call
    const res = await UsersAuthService.delete(deleteReq, _ctx);

    // check: the error, nothing else
    chai.expect(res).to.deep.equal(fail);
    chai.expect(stubLogin.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the login can not be removed: the error (the user is deleted: it can not log in anyway); a login that does not
   * exist anymore is not an error
   */
  it('should delete fail when the login can not be removed, and ignore a missing login', async () => {
    // stub: the right password, the user is deleted; the login can not be removed
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...TestConstants.UsersAuth[0] } });
    sinon.stub(UsersRest, 'delete').resolves({ status: 200, value: {} });
    const stubLogin = sinon.stub(DbOpsUtils, 'delete').resolves(fail);
    const stubEndAll = sinon.stub(UsersAuthSessionsService, 'endAll').resolves({ status: 200, value: 1 });
    sinon.stub(EventsRest, 'raiseEventForObject');
    sinon.stub(UsersAuthRest, 'raiseNotification');

    // call
    const res = await UsersAuthService.delete(deleteReq, _ctx);

    // check: the error, the sessions are not ended here
    chai.expect(res).to.deep.equal(fail);
    chai.expect(stubEndAll.callCount).to.equal(0);

    // case: the login does not exist anymore: done
    stubLogin.resolves({ status: 404, error: { message: 'Not found' } });
    const resMissing = await UsersAuthService.delete(deleteReq, _ctx);
    chai.expect(resMissing.status).to.equal(200);
    chai.expect(stubEndAll.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the check of the current password, for another service (the disable of the own school): the user of the request
   * (in the service token), its password checked as a login
   */
  it('should check the password of the user of the request', async () => {
    const testUser = _.cloneDeep(TestConstants.UsersAuth[0]);

    // stub: the login record of the user
    const stubGet = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...testUser } });

    // call
    const res = await UsersAuthService.checkPassword(deleteReq, _ctx);

    // check: the login of the current user
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubGet.firstCall.args[1]).to.equal(testUser.id);

    // case: a wrong password: 409 (the session is valid)
    const resWrong = await UsersAuthService.checkPassword({ password: `${deleteReq.password}1` }, _ctx);
    chai.expect(resWrong.status).to.equal(409);

    // case: no password, no body: 400; no user (a call without the user of a request): 401, nothing is read
    stubGet.resetHistory();
    chai.expect((await UsersAuthService.checkPassword({}, _ctx)).status).to.equal(400);
    chai.expect((await UsersAuthService.checkPassword(undefined, _ctx)).status).to.equal(400);
    const resNoUser = await UsersAuthService.checkPassword(deleteReq, { ..._ctx, username: undefined });
    chai.expect(resNoUser.status).to.equal(401);
    chai.expect(stubGet.callCount).to.equal(0);
  }).timeout(10000);
});
