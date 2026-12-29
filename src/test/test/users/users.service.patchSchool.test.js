const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');
const NotificationsUtils = require('../../../core/utils/base-service.notifications.utils.js');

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
   * patchSchool with success no remove
   */
  it('should patchSchool with success no remove', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const patchReq = {
      add: {
        schools: _.cloneDeep(testUser.schools),
      },
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.get called`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'patch').callsFake((config, objID, patchObj) => {
      console.log(`\nDbOpsUtils.patch called`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').callsFake(() => {
      console.log(`\nEventsRest.raiseEventForObject called`);
    });

    let stubUsersRest = sinon.stub(UsersRest, 'raiseNotification').callsFake(() => {
      console.log(`\nUsersRest raiseNotification called`);
    });

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersRest.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: testUser.id,
        name: testUser.name,
        type: testUser.type,
        status: testUser.status,
      },
    });
  }).timeout(10000);

  /**
   * patchSchool with success with remove
   */
  it('should patchSchool with success with remove', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    // remove first school completely
    // remove first role from second school
    const patchReq = {
      remove: {
        schools: _.cloneDeep(testUser.schools.slice(0, 2)),
      },
    };
    patchReq.remove.schools[1].roles = patchReq.remove.schools[1].roles.slice(0, 1);

    const remainingSchools = _.cloneDeep(testUser.schools.slice(1));
    remainingSchools[0].roles = remainingSchools[0].roles.slice(1);

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.get called`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'patch').callsFake((config, objID, patchInfo) => {
      console.log(`\nDbOpsUtils.patch called ${JSON.stringify({ objID, patchInfo }, null, 2)}`);

      return {
        status: 200,
        value: { ...testUser, schools: remainingSchools },
      };
    });

    let stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').callsFake((service, action, objTarget, objArg) => {
      console.log(
        `\nEventsRest.raiseEventForObject called ${JSON.stringify({ service, action, objTarget, objArg }, null, 2)}`
      );
    });

    let stubUsersRest = sinon.stub(UsersRest, 'raiseNotification');
    stubUsersRest.onCall(0).callsFake((notificationType, objs) => {
      console.log(`\nUsersRest raiseNotification called`);
      console.log(`\nNotificationType: ${JSON.stringify(notificationType, null, 2)}`);
      console.log(`\nNotifications: ${JSON.stringify(objs, null, 2)}`);

      chai.expect(notificationType).to.equal(NotificationsUtils.Constants.Notification.Modified);
      chai.expect(objs).to.deep.equal([
        {
          id: testUser.id,
          name: testUser.name,
          type: testUser.type,
          status: testUser.status,
          email: testUser.email,
          schools: remainingSchools,
        },
      ]);
    });
    stubUsersRest.onCall(1).callsFake((notificationType, objs) => {
      console.log(`\nUsersRest raiseNotification called`);
      console.log(`\nNotificationType: ${JSON.stringify(notificationType, null, 2)}`);
      console.log(`\nNotifications: ${JSON.stringify(objs, null, 2)}`);

      chai.expect(notificationType).to.equal(UsersConstants.Notification.RoleRemoved); // the user still exists
      chai.expect(objs).to.deep.equal([
        {
          id: testUser.id,
          name: testUser.name,
          type: testUser.type,
          status: testUser.status,
          email: testUser.email,
          schools: [
            testUser.schools[0],
            {
              ...testUser.schools[1],
              roles: testUser.schools[1].roles.slice(0, 1),
            },
          ],
        },
      ]);
    });

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(stubPopulateReferences.callCount).to.equal(1);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubEvent.callCount).to.equal(1);
    chai.expect(stubUsersRest.callCount).to.equal(2);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: testUser.id,
        name: testUser.name,
        type: testUser.type,
        status: testUser.status,
      },
    });
  }).timeout(10000);

  /**
   * patchSchool fail validation
   */
  it('should patchSchool fail validation', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const patchReq = {
      add: {
        ...testUser,
      },
    };

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "add.id" is not allowed');
  }).timeout(10000);

  /**
   * patchSchool fail get
   */
  it('should patchSchool fail get', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const patchReq = {
      add: {
        schools: _.cloneDeep(testUser.schools),
      },
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.get called`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 500,
      error: {
        message: 'Test error message',
        error: 'Error: Test error',
      },
    });
  }).timeout(10000);

  /**
   * patchSchool fail references
   */
  it('should patchSchool fail references', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const patchReq = {
      add: {
        schools: _.cloneDeep(testUser.schools),
      },
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.get called`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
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
   * patchSchool fail patch
   */
  it('should patchSchool fail patch', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);
    const testUser = testUsers[0];

    const patchReq = {
      add: {
        schools: _.cloneDeep(testUser.schools),
      },
    };

    // stub
    let stubGet = sinon.stub(DbOpsUtils, 'getOne').callsFake((config, objID) => {
      console.log(`\nDbOpsUtils.get called`);
      return {
        status: 200,
        value: { ...testUser },
      };
    });

    let stubPopulateReferences = sinon.stub(ReferencesUtils, 'populateReferences').callsFake(() => {
      return { status: 200, value: true };
    });

    let stubBase = sinon.stub(DbOpsUtils, 'patch').callsFake((config, objID, patchObj) => {
      console.log(`\nDbOpsUtils.patch called`);
      return { status: 500, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await UsersService.patchSchool(testUser.id, patchReq, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubGet.callCount).to.equal(1);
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
   * the roles removed: the ones of the user before that the user after does not have, and the ones the patch removes
   * that the user after does not have, also when the user before (a separate read) did not have them yet (added by
   * another request in between); a role is notified once
   */
  it('should notify a role the patch removed, also one the user did not have when it was read', async () => {
    // stub: the user read before the patch has the student role in A; the professor role was added just after
    const before = {
      id: 'user1',
      name: 'Jane',
      type: 'user',
      status: 'active',
      schools: [{ id: 'A', roles: ['student'] }],
    };
    const after = { ...before, schools: [{ id: 'A', roles: ['student'] }] };
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: before });
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    sinon.stub(DbOpsUtils, 'patch').resolves({ status: 200, value: after });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves();
    const stubNotification = sinon.stub(UsersRest, 'raiseNotification').resolves();

    // call: the patch removes the professor role
    const res = await UsersService.patchSchool(
      'user1',
      { remove: { schools: [{ id: 'A', roles: ['professor'] }] } },
      _ctx
    );

    // check: the professor role in A is removed (the user before did not have it)
    chai.expect(res.status).to.equal(200);
    chai.expect(stubNotification.secondCall.args[0]).to.equal('roleRemoved');
    chai.expect(stubNotification.secondCall.args[1][0].schools).to.deep.equal([{ id: 'A', roles: ['professor'] }]);

    // call: the user before has both roles, the patch removes the professor role: notified once
    stubNotification.resetHistory();
    DbOpsUtils.getOne.resolves({
      status: 200,
      value: { ...before, schools: [{ id: 'A', roles: ['student', 'professor'] }] },
    });
    await UsersService.patchSchool('user1', { remove: { schools: [{ id: 'A', roles: ['professor'] }] } }, _ctx);
    chai.expect(stubNotification.secondCall.args[1][0].schools).to.deep.equal([{ id: 'A', roles: ['professor'] }]);

    // call: the patch removes a role the user still has (added again by another request): not notified
    stubNotification.resetHistory();
    DbOpsUtils.patch.resolves({
      status: 200,
      value: { ...before, schools: [{ id: 'A', roles: ['student', 'professor'] }] },
    });
    DbOpsUtils.getOne.resolves({ status: 200, value: { ...before, schools: [{ id: 'A', roles: ['student'] }] } });
    await UsersService.patchSchool('user1', { remove: { schools: [{ id: 'A', roles: ['professor'] }] } }, _ctx);
    chai.expect(stubNotification.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the schools of the memberships the patch added, read again after the write: a school changed between its read
   * and the write (disabled by the portal admin) is applied to the memberships, a deleted one is removed; nothing is
   * written when they did not change; a failed read does not fail the patch
   */
  it('should apply a change of a school made while its membership was written', async () => {
    // stub: the membership of school A written with A active (modifiedCount 1); A is disabled meanwhile (2)
    const user = { id: 'user1', name: 'Jane', type: 'user', status: 'active', schools: [] };
    const schoolRead = { name: 'North', type: 'school', status: 'active', createdTimestamp: 't1', modifiedCount: 1 };
    const schoolNow = { id: 'A', ...schoolRead, status: 'disabled', modifiedCount: 2 };
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: user });
    sinon.stub(ReferencesUtils, 'populateReferences').callsFake((config, objs) => {
      if (objs[1]?.schools) {
        objs[1].schools = objs[1].schools.map((school) => ({ ...school, ...schoolRead }));
      }
      return { status: 200, value: true };
    });
    sinon.stub(DbOpsUtils, 'patch').resolves({ status: 200, value: user });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves();
    sinon.stub(UsersRest, 'raiseNotification').resolves();
    const stubSchools = sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [schoolNow] });
    const stubUpdate = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .resolves({ status: 200, value: true, ids: ['user1'] });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: true });
    sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] }); // no pending users
    const patchReq = () => ({ add: { schools: [{ id: 'A', roles: ['student'] }] } });

    // call
    let res = await UsersService.patchSchool('user1', patchReq(), _ctx);

    // check: A read again on the primary, its change applied to the memberships (only the older ones)
    chai.expect(res.status).to.equal(200);
    chai.expect(stubSchools.firstCall.args[0]).to.deep.equal(['A']);
    chai.expect(stubSchools.firstCall.args[3]).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });
    chai.expect(stubUpdate.callCount).to.equal(1);
    chai.expect(stubUpdate.firstCall.args[1].fieldName).to.equal('schools[]');
    chai.expect(stubUpdate.firstCall.args[2]).to.deep.equal(schoolNow);
    chai.expect(stubRemove.callCount).to.equal(0);

    // call: A did not change: nothing written
    stubUpdate.resetHistory();
    stubSchools.resolves({ status: 200, value: [{ id: 'A', ...schoolRead }] });
    await UsersService.patchSchool('user1', patchReq(), _ctx);
    chai.expect(stubUpdate.callCount).to.equal(0);

    // call: A created again with the same id (another createdTimestamp): applied
    stubSchools.resolves({ status: 200, value: [{ id: 'A', ...schoolRead, createdTimestamp: 't2' }] });
    await UsersService.patchSchool('user1', patchReq(), _ctx);
    chai.expect(stubUpdate.callCount).to.equal(1);

    // call: A deleted meanwhile: removed from the memberships
    stubSchools.resolves({ status: 200, value: [] });
    await UsersService.patchSchool('user1', patchReq(), _ctx);
    chai.expect(stubRemove.callCount).to.equal(1);
    chai.expect(stubRemove.firstCall.args[2].id).to.equal('A');

    // call: the read again fails: the patch is done (the failure is logged)
    stubSchools.resolves({ status: 500, error: { message: 'Failed' } });
    res = await UsersService.patchSchool('user1', patchReq(), _ctx);
    chai.expect(res.status).to.equal(200);

    // call: a patch that adds no membership: nothing read again
    stubSchools.resetHistory();
    await UsersService.patchSchool('user1', { remove: { schools: [{ id: 'A', roles: ['student'] }] } }, _ctx);
    chai.expect(stubSchools.callCount).to.equal(0);
  }).timeout(10000);
});
