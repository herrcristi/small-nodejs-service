const _ = require('lodash');
const sinon = require('sinon');
const chai = require('chai');

const JwtUtils = require('../../../core/utils/jwt.utils.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');
const UsersLocalAuthService = require('../../../services/users-auth/users-local-auth.service.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Users Auth Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  // the agreements (all of them are pending for an account created before them)
  const names = Object.keys(UsersRest.Constants.Agreements);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a session of a user that has not accepted the current agreements (an account created before them, or a changed
   * document): only the routes to accept them, read the current user, log out and delete its account are allowed (with
   * the pending agreements in the answer); the other routes are refused (403), also the ones of its roles
   */
  it('should allow only the agreements routes until the agreements are accepted', async () => {
    // a student, without agreements (an account created before them)
    const user = {
      id: 'user1',
      email: 'big.ben@testdomain.test',
      name: 'Big Ben',
      status: 'active',
      schools: [{ id: 'school-univ1', name: 'University One', status: 'active', roles: ['student'] }],
    };
    const stubUser = sinon.stub(UsersRest, 'getOne').resolves({ status: 200, value: user }); // a read: by its id
    const stubPrimary = sinon.stub(UsersRest, 'getOneByEmail').resolves({ status: 200, value: user }); // on the primary
    sinon.stub(JwtUtils, 'decrypt').returns({ status: 200, value: 'decoded' });
    sinon.stub(UsersLocalAuthService, 'validateToken').returns({
      status: 200,
      value: { username: user.email, userID: user.id },
    });
    const session = { id: 'session1', purpose: 'session', expiresAt: new Date(Date.now() + 60 * 1000) };
    sinon.stub(UsersAuthSessionsService, 'check').resolves({ status: 200, value: session });
    const validate = (method, route, reqUrl, tenantID) =>
      UsersAuthService.validate({ token: 'token', method, route }, { ..._ctx, reqUrl, tenantID });

    // check: the routes of the agreements, with the pending agreements in the answer
    for (const [method, route, reqUrl] of [
      ['GET', '/api/v1/users-auth/me', '/api/v1/users-auth/me'],
      ['POST', '/api/v1/users/:id/agreements', `/api/v1/users/${user.id}/agreements`],
      ['POST', '/api/v1/users-auth/logout', '/api/v1/users-auth/logout'],
      ['DELETE', '/api/v1/users-auth', '/api/v1/users-auth'],
    ]) {
      const res = await validate(method, route, reqUrl);
      chai.expect(res.status, `${method} ${route}`).to.equal(200);
      chai.expect(res.value.agreementsPending).to.deep.equal(names);
    }

    // check: the other routes are refused, also a route of its role in its school and its own profile
    for (const [method, route, reqUrl, tenantID] of [
      ['GET', '/api/v1/schedules', '/api/v1/schedules', user.schools[0].id],
      ['GET', '/api/v1/users/:id', `/api/v1/users/${user.id}`, user.schools[0].id],
      ['PUT', '/api/v1/users-auth/password', '/api/v1/users-auth/password'],
    ]) {
      const res = await validate(method, route, reqUrl, tenantID);
      chai.expect(res.status, `${method} ${route}`).to.equal(403);
      chai.expect(res.error.message).to.equal('The agreements must be accepted');
    }

    // case: the agreements of another user: refused (the route of the current user only, as the other routes of a user)
    const resOther = await validate('POST', '/api/v1/users/:id/agreements', '/api/v1/users/user2/agreements');
    chai.expect(resOther.status).to.equal(403);
    chai.expect(resOther.error.message).to.equal('Failed to validate school');

    // case: one document changed after it was accepted: only that one is pending, the session is still limited
    const older = _.cloneDeep(TestConstants.AcceptedAgreements);
    older.terms.version = 0;
    user.agreements = older;
    const resOlder = await validate('GET', '/api/v1/users-auth/me', '/api/v1/users-auth/me');
    chai.expect(resOlder.value.agreementsPending).to.deep.equal(['terms']);
    const resOlderSchedules = await validate('GET', '/api/v1/schedules', '/api/v1/schedules', user.schools[0].id);
    chai.expect(resOlderSchedules.status).to.equal(403);

    // case: the current agreements are accepted: the routes of its roles, nothing pending
    user.agreements = _.cloneDeep(TestConstants.AcceptedAgreements);
    const resAccepted = await validate('GET', '/api/v1/schedules', '/api/v1/schedules', user.schools[0].id);
    chai.expect(resAccepted.status).to.equal(200);
    chai.expect(resAccepted.value.agreementsPending).to.deep.equal([]);

    // case: a read on a secondary that does not see the acceptance yet (the replication lag): checked again on the
    // primary, where it is accepted
    stubUser.resetHistory();
    stubPrimary.resetHistory();
    stubUser.resolves({ status: 200, value: { ...user, agreements: undefined } });
    const accepted = { ...user, agreements: _.cloneDeep(TestConstants.AcceptedAgreements) };
    stubPrimary.resolves({ status: 200, value: accepted });
    const resLag = await validate('GET', '/api/v1/schedules', '/api/v1/schedules', user.schools[0].id);
    chai.expect(resLag.status).to.equal(200);
    chai.expect(stubUser.callCount).to.equal(1);
    chai.expect(stubPrimary.callCount).to.equal(1);
    chai.expect(stubPrimary.firstCall.args[3]).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });
  }).timeout(10000);

  /**
   * the login of a user that has not accepted the agreements is not refused: its answer has the pending agreements (the
   * application asks for them), the current ones: none
   */
  it('should login with the pending agreements', async () => {
    // a student, without agreements (an account created before them)
    const user = {
      id: 'user1',
      email: 'big.ben@testdomain.test',
      name: 'Big Ben',
      status: 'active',
      schools: [{ id: 'school-univ1', name: 'University One', status: 'active', roles: ['student'] }],
    };

    // stub: the password, the user, the session and its token, the event
    sinon.stub(UsersLocalAuthService, 'login').resolves({ status: 200, value: 'provider-token', salt: 'salt1' });
    sinon.stub(UsersLocalAuthService, 'checkSamePassword').resolves({ status: 200, value: true });
    const stubUser = sinon.stub(UsersRest, 'getOneByEmail').resolves({ status: 200, value: user });
    sinon
      .stub(UsersAuthSessionsService, 'create')
      .resolves({ status: 201, value: { id: 'session1', secret: 'secret1', expiresAt: new Date() } });
    sinon.stub(UsersLocalAuthService, 'getToken').resolves({ status: 200, value: 'token' });
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 'encrypted' });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves();

    // call
    const res = await UsersAuthService.login({ username: user.email, password: 'Password1!' }, { ..._ctx });

    // check: logged in, with all the agreements to accept
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value.agreementsPending).to.deep.equal(names);
    chai.expect(stubUser.firstCall.args[1].agreements).to.equal(1); // read with the user

    // case: the current agreements are accepted
    user.agreements = _.cloneDeep(TestConstants.AcceptedAgreements);
    const resAccepted = await UsersAuthService.login({ username: user.email, password: 'Password1!' }, { ..._ctx });
    chai.expect(resAccepted.value.agreementsPending).to.deep.equal([]);
  }).timeout(10000);
});
