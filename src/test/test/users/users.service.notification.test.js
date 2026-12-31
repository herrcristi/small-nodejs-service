const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const UsersReferencesService = require('../../../services/users/users.references.service.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Users Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };
  const fail = { status: 500, error: { message: 'Database failure' } };

  before(async function () {});

  beforeEach(async function () {
    // the notifications of the users (none is expected)
    sinon.stub(UsersRest, 'raiseNotification');
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * schools notification: where a modified school is referenced in the memberships it is updated, a deleted school
   * is removed from the memberships; nothing is notified
   */
  it('should do notification with success', async () => {
    // stub: user1 references an older school1
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 1 });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });
    sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] }); // no pending user of the deleted school

    // call
    const northSchool = { id: 'school1', name: 'North High School', status: 'disabled', modifiedCount: 3, extra: 1 };
    const southSchool = { id: 'school2', name: 'South High School' };
    const notification = { serviceName: 'schools', modified: [northSchool], removed: [southSchool] };
    const res = await UsersReferencesService.notification(notification, _ctx);

    // check: the referenced school (only its fields), the removed school, nothing notified
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubUpdateReferences.firstCall.args[1].fieldName).to.equal('schools[]');
    chai
      .expect(stubUpdateReferences.firstCall.args[2])
      .to.include({ id: 'school1', status: 'disabled', modifiedCount: 3 });
    chai.expect(stubUpdateReferences.firstCall.args[2]).to.not.have.property('extra');
    chai.expect(stubRemove.firstCall.args[2].id).to.equal('school2');
    chai.expect(UsersRest.raiseNotification.callCount).to.equal(0);

    // check: a school can have very many users, their ids are not asked
    chai.expect(stubUpdateReferences.firstCall.args[4]).to.deep.equal({ withoutIDs: true });
    chai.expect(stubRemove.firstCall.args[4]).to.deep.equal({ withoutIDs: true });

    // case: only one kind of change
    const resRemoved = await UsersReferencesService.notification(
      { serviceName: 'schools', removed: [southSchool] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });
    const resModified = await UsersReferencesService.notification(
      { serviceName: 'schools', modified: [northSchool] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });

    // case: failures
    stubRemove.resolves(fail);
    chai.expect(await UsersReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    stubUpdateReferences.resolves(fail);
    chai.expect(await UsersReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a failure does not stop the schools notification: the next schools and the deleted schools are still done, and
   * the first failure is returned at the end
   */
  it('should do the next schools after a failure of the schools notification', async () => {
    // stub: the referenced school1 can not be updated
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences');
    stubUpdateReferences.onFirstCall().resolves(fail);
    stubUpdateReferences.onSecondCall().resolves({ status: 200, value: 1 });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });
    sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] }); // no pending user of the deleted school

    // call: school1 and school2 changed, school3 was deleted
    const northSchool = { id: 'school1', name: 'North High School', modifiedCount: 3 };
    const southSchool = { id: 'school2', name: 'South High School', modifiedCount: 2 };
    const westSchool = { id: 'school3', name: 'West High School' };
    const notification = { serviceName: 'schools', modified: [northSchool, southSchool], removed: [westSchool] };
    const res = await UsersReferencesService.notification(notification, _ctx);

    // check: the first failure is returned, school2 and school3 are still done
    chai.expect(res).to.deep.equal(fail);
    chai.expect(stubUpdateReferences.secondCall.args[2].id).to.equal('school2');
    chai.expect(stubRemove.firstCall.args[2].id).to.equal('school3');
  }).timeout(10000);

  /**
   * a deleted school: the users invited only to it that never logged in are removed (with their login: the removed
   * notification), the others only lose the membership; a failure is logged, the next ones are still done
   */
  it('should remove the pending users of a deleted school', async () => {
    // stub: jane and john were invited only to the deleted school, never logged in
    const stubGet = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'jane' }, { id: 'john' }] });
    const stubDelete = sinon.stub(DbOpsUtils, 'delete').callsFake((config, id) => ({ status: 200, value: { id } }));
    sinon.stub(EventsRest, 'raiseEventForObject');
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });

    // call
    const notification = { serviceName: 'schools', removed: [{ id: 'school2', name: 'South High School' }] };
    const res = await UsersReferencesService.notification(notification, _ctx);

    // check: the pending users of only this school (read on the primary) lose it and are removed, then the memberships
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    const [, filter, , options] = stubGet.firstCall.args;
    chai.expect(filter.filter).to.deep.equal({ status: 'pending', 'schools.id': 'school2', schools: { $size: 1 } });
    chai.expect(options.readPreference).to.equal(DbOpsUtils.Constants.ReadPrimary);
    chai.expect(stubDelete.args.map(([, id]) => id)).to.deep.equal(['jane', 'john']);
    chai.expect(UsersRest.raiseNotification.callCount).to.equal(2); // removed: their logins are removed too
    const [pendingRemove, membersRemove] = stubRemove.args;
    chai.expect(stubRemove.callCount).to.equal(2);
    chai.expect([pendingRemove[2].id, membersRemove[2].id]).to.deep.equal(['school2', 'school2']);
    chai.expect(pendingRemove[4]).to.deep.equal({ filter: { id: { $in: ['jane', 'john'] } } });
    chai.expect(stubRemove.firstCall.calledBefore(stubDelete.firstCall)).to.equal(true);
    chai.expect(stubDelete.lastCall.calledBefore(stubRemove.secondCall)).to.equal(true);

    // case: a user can not be removed: the next one is still removed, the memberships too, the failure at the end
    stubDelete.resetHistory();
    stubDelete.onFirstCall().resolves(fail);
    stubDelete.onSecondCall().resolves({ status: 200, value: { id: 'john' } });
    stubRemove.resetHistory();
    chai.expect(await UsersReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    chai.expect(stubDelete.callCount).to.equal(2);
    chai.expect(stubRemove.callCount).to.equal(2);

    // case: the pending users still have the school: they are not removed, the memberships are tried again
    stubDelete.resetHistory();
    stubRemove.resetHistory();
    stubRemove.onFirstCall().resolves(fail);
    chai.expect(await UsersReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    chai.expect([stubDelete.callCount, stubRemove.callCount]).to.deep.equal([0, 2]);

    // case: the pending users can not be read: the memberships are still removed, the failure at the end
    stubGet.resolves(fail);
    stubRemove.resetHistory();
    chai.expect(await UsersReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    chai.expect(stubRemove.callCount).to.equal(1); // only the memberships
  }).timeout(10000);

  /**
   * the notifications of the other services are ignored (no reference to them), an invalid one is refused
   */
  it('should notification fail validation', async () => {
    // call: another service
    const res = await UsersReferencesService.notification(
      { serviceName: 'events', modified: [{ id: 'event1' }] },
      _ctx
    );
    chai.expect(res).to.deep.equal({ status: 200, value: false });

    // call: no service name
    const resInvalid = await UsersReferencesService.notification({ modified: [{ id: 'school1' }] }, _ctx);
    chai.expect(resInvalid.status).to.equal(400);
    chai.expect(resInvalid.error.message).to.equal('Failed to validate schema. Error: "serviceName" is required');
  }).timeout(10000);
});
