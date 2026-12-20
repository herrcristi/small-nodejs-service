const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');
const NotificationsUtils = require('../../../core/utils/base-service.notifications.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSignupService = require('../../../services/users-auth/users-auth.signup.service.js');
const UsersAuthSetupService = require('../../../services/users-auth/users-auth.setup.service.js');
const SchoolsSetupService = require('../../../services/schools/schools.setup.service.js');
const EmailsUtils = require('../../../core/utils/emails.utils.js');
const ConfigServices = require('../../../services/config.services.js');
const SchoolsDatabase = require('../../../services/schools/schools.database.js');
const UsersAuthDatabase = require('../../../services/users-auth/users-local-auth.database.js');
const UsersAuthSessionsDatabase = require('../../../services/users-auth/users-auth.sessions.database.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const EventsDatabase = require('../../../services/events/events.database.js');
const AdminsDatabase = require('../../../services/admins/admins.database.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const ProfessorsDatabase = require('../../../services/professors/professors.database.js');
const ClassesDatabase = require('../../../services/classes/classes.database.js');
const LocationsDatabase = require('../../../services/locations/locations.database.js');
const GroupsDatabase = require('../../../services/groups/groups.database.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');

describe('Users Auth Rest', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * rest validate
   */
  it('should call validate via rest', async () => {
    // stub
    let stub = sinon.stub(RestCommsUtils, 'validate').callsFake(() => {
      console.log(`\nRestCommUtils.validate called\n`);
      return { status: 200, value: 'dummy' };
    });

    // call
    let res = await UsersAuthRest.validate({ token: 'token' }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stub.callCount).to.equal(1);
    chai.expect(res?.value).to.equal('dummy');
  }).timeout(10000);

  /**
   * rest check password: an internal call, the password in its body
   */
  it('should check the password via rest', async () => {
    // stub
    const stub = sinon.stub(RestCommsUtils, 'call').resolves({ status: 200, value: true });

    // call
    const res = await UsersAuthRest.checkPassword({ password: 'Passw0rd!' }, _ctx);

    // check: the internal route, the password as the body (and the param of the local call)
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    const [config] = stub.firstCall.args;
    chai
      .expect(config)
      .to.deep.include({ serviceName: 'users-auth-internal', method: 'POST', path: '/check-password' });
    chai.expect(config.body).to.deep.equal({ password: 'Passw0rd!' });
    chai
      .expect(config.localCall)
      .to.deep.equal({ fn: 'checkPassword', params: { objInfo: { password: 'Passw0rd!' } } });
  }).timeout(10000);

  /**
   * rest notification
   */
  it('should do notification a call via rest', async () => {
    // stub
    let stub = sinon.stub(RestCommsUtils, 'notification').callsFake(() => {
      console.log(`\nRestCommUtils.notification called\n`);
      return { status: 200, value: true };
    });

    // call
    let res = await UsersAuthRest.notification({}, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stub.callCount).to.equal(1);
    chai.expect(res?.value).to.equal(true);
  }).timeout(10000);

  /**
   * subscribe
   */
  it('should do subscribe', async () => {
    // call
    let res = await UsersAuthRest.subscribe({ callback: null, projection: { id: 1 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check

    chai.expect(res?.value).to.equal(true);
  }).timeout(10000);

  /**
   * consume
   */
  it('should do consume', async () => {
    // stub
    let stub = sinon.stub(NotificationsUtils, 'consume').callsFake(() => {
      console.log(`\nNotificationsUtils.consume called\n`);
      return { status: 200, value: true };
    });

    // call
    let res = await UsersAuthRest.consume({ callback: null, projection: { id: 1 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stub.callCount).to.equal(1);
    chai.expect(res?.value).to.equal(true);
  }).timeout(10000);

  /**
   * raiseNotification
   */
  it('should do raiseNotification', async () => {
    // stub
    let stub = sinon.stub(NotificationsUtils, 'raiseNotification').callsFake(() => {
      console.log(`\nNotificationsUtils.raiseNotification called\n`);
      return { status: 200, value: true };
    });

    // call
    let res = await UsersAuthRest.raiseNotification(
      NotificationsUtils.Constants.Notification.Added,
      [{ id: 'id1' }],
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stub.callCount).to.equal(1);
    chai.expect(res?.value).to.equal(true);
  }).timeout(10000);
});
