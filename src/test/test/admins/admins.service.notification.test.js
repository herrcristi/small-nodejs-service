const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const AdminsReferencesService = require('../../../services/admins/admins.references.service.js');
const AdminsRest = require('../../../services/rest/admins.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Admins Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Admins', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Database failure' } };

  // the users with the admin role in the school, as notified by the users service
  const janeSmith = {
    id: 'user1',
    name: 'Jane Smith',
    type: 'user',
    status: 'active',
    email: 'jane.smith@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['admin'] }],
  };
  const johnBrown = {
    id: 'user2',
    name: 'John Brown',
    type: 'user',
    status: 'active',
    email: 'john.brown@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['admin'] }],
  };
  const emilyClark = {
    id: 'user3',
    name: 'Emily Clark',
    type: 'user',
    status: 'active',
    email: 'emily.clark@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['admin'] }],
  };
  const michaelDavis = {
    id: 'user4',
    name: 'Michael Davis',
    type: 'user',
    status: 'pending',
    email: 'michael.davis@testdomain.test',
    modifiedCount: 1,
    schools: [{ id: 'school1', roles: ['admin'] }],
  };

  /**
   * the admins records of the school (by id), read by getAllByIDs and getOne
   */
  const stubAdminsRecords = (admins) => {
    sinon.stub(DbOpsUtils, 'getAllByIDs').callsFake((config, ids) => {
      const found = ids.filter((id) => admins[id]);
      const records = found.map((id) => admins[id]);
      return { status: 200, value: records };
    });
    sinon.stub(DbOpsUtils, 'getOne').callsFake((config, id) => {
      if (!admins[id]) {
        return { status: 404, error: { message: 'Not found' } };
      }
      return { status: 200, value: admins[id] };
    });
  };

  /**
   * the action of each event that was raised
   */
  const getEventsActions = () => EventsRest.raiseEventForObject.args.map((args) => args[1]);

  before(async function () {});

  beforeEach(async function () {
    // the events and the notifications of the admins
    sinon.stub(EventsRest, 'raiseEventForObject');
    sinon.stub(AdminsRest, 'raiseNotification');
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the users with the admin role: a new admin is created; the referenced user of an existing one is updated (only
   * an older one): a trace is an admin again (with an event); the trace of a user invited again is kept while the user
   * is pending (nothing is changed or notified until its first login)
   */
  it('should save the admins of the users with the admin role', async () => {
    // stub: user2 is an admin, user3 a trace of a removed role, user4 a trace of a deleted account; user1 is new
    stubAdminsRecords({
      user2: { id: 'user2', user: { id: 'user2', status: 'pending' } },
      user3: { id: 'user3', user: { id: 'user3', status: 'removed' } },
      user4: { id: 'user4', user: { id: 'user4', status: 'deleted' } },
    });
    sinon.stub(ReferencesUtils, 'populateReferences').callsFake((config, objInfo) => {
      objInfo.user = { id: objInfo.id, name: 'Jane Smith', status: 'active' };
      return { status: 200, value: true };
    });
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, objInfo) => ({ status: 201, value: objInfo }));
    const stubUpdateReferences = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .callsFake((config, ref, referencedUser) => {
        return { status: 200, value: 1, ids: [referencedUser.id] };
      });

    // call: user1 got the role, user2 logged in, user3 got the role again, user4 was invited again (pending)
    const notification = { serviceName: 'users', added: [janeSmith, michaelDavis], modified: [johnBrown, emilyClark] };
    const res = await AdminsReferencesService.notification(notification, _ctx);

    // check: the new admin, with its referenced user
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubPost.callCount).to.equal(1);
    chai.expect(stubPost.firstCall.args[1]).to.include({ id: 'user1' });

    // check: its user is filled from the notified user (the answer of the write that notified it), not read again
    const writtenTargets = ReferencesUtils.populateReferences.firstCall.args[3];
    chai.expect(writtenTargets).to.deep.equal({ user: janeSmith });

    // check: the referenced users user2 and user3 (only their referenced fields), not the pending user4
    chai.expect(stubUpdateReferences.args.map((args) => args[2].id)).to.deep.equal(['user2', 'user3']);
    chai.expect(stubUpdateReferences.firstCall.args[1].fieldName).to.equal('user');
    chai.expect(stubUpdateReferences.firstCall.args[2]).to.not.have.property('schools');

    // check: the trace of user3 is an admin again (an event)
    chai.expect(getEventsActions()).to.deep.equal(['post', 'restore']);

    // check: nothing is notified (no other service references the admins)
    const modified = AdminsRest.raiseNotification.args.filter((args) => args[0] === 'modified');
    chai.expect(modified.length).to.equal(0);
  }).timeout(10000);

  /**
   * the users without the admin role (keep setting): an admin that never logged in leaves nothing; the others stay as
   * traces, removed (the role was removed) or deleted (the account was deleted), with an event; a trace is not changed
   */
  it('should keep the admins of the removed users as traces', async () => {
    // stub: the setting keeps them; user3 is already a trace; user4 never logged in; there is no record of user5
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'keep' } });
    stubAdminsRecords({
      user1: { id: 'user1', user: { id: 'user1', status: 'active' } },
      user2: { id: 'user2', user: { id: 'user2', status: 'active' } },
      user3: { id: 'user3', user: { id: 'user3', status: 'removed' } },
      user4: { id: 'user4', user: { id: 'user4', status: 'pending' } },
    });
    const stubDelete = sinon.stub(DbOpsUtils, 'delete').resolves({ status: 200, value: { id: 'user4', user: {} } });
    const stubPut = sinon.stub(DbOpsUtils, 'put').callsFake((config, id, changes) => ({
      status: 200,
      value: { id, user: { id, name: 'Jane Smith', status: changes['user.status'] } },
    }));

    // call: user1 lost the role, user2 deleted its account, user3 lost it before
    const deletedAccount = { ...johnBrown, status: 'deleted' };
    const noRecord = { ...janeSmith, id: 'user5' };
    const notification = {
      serviceName: 'users',
      removed: [janeSmith, deletedAccount, emilyClark, michaelDavis, noRecord],
    };
    const res = await AdminsReferencesService.notification(notification, _ctx);

    // check: the setting of the school
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(SchoolsRest.getSettings.firstCall.args[0]).to.equal('school1');

    // check: the one that never logged in is deleted
    chai.expect(stubDelete.callCount).to.equal(1);
    chai.expect(stubDelete.firstCall.args[1]).to.equal('user4');

    // check: the traces, only the status of the referenced user with its translations (the one that was already a
    // trace is not changed)
    chai.expect(stubPut.args.map((args) => args[1])).to.deep.equal(['user1', 'user2']);
    chai.expect(stubPut.firstCall.args[2]).to.deep.equal({
      'user.status': 'removed',
      '_lang_en.user.status': 'Removed',
      '_lang_ro.user.status': 'Eliminat',
    });
    chai.expect(stubPut.secondCall.args[2]).to.deep.equal({
      'user.status': 'deleted',
      '_lang_en.user.status': 'Deleted',
      '_lang_ro.user.status': 'Șters',
    });
    chai.expect(getEventsActions()).to.have.members(['delete', 'remove', 'accountDeleted']);
  }).timeout(10000);

  /**
   * the users without the admin role (delete setting): the admins are deleted (one that is not there is fine)
   */
  it('should delete the admins of the removed users by the setting of the school', async () => {
    // stub: the setting deletes them; user2 has no record
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'delete' } });
    stubAdminsRecords({ user1: { id: 'user1', user: { id: 'user1', status: 'active' } } });
    const stubDelete = sinon.stub(DbOpsUtils, 'delete');
    stubDelete.resolves({ status: 200, value: { id: 'user1', user: { name: 'Jane Smith' } } });
    const stubPut = sinon.stub(DbOpsUtils, 'put');

    // call
    const notification = { serviceName: 'users', removed: [janeSmith, johnBrown] };
    const res = await AdminsReferencesService.notification(notification, _ctx);

    // check: deleted, with the removed notification, no trace
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubDelete.callCount).to.equal(1);
    chai.expect(stubPut.callCount).to.equal(0);
    chai.expect(AdminsRest.raiseNotification.firstCall.args[0]).to.equal('removed');
  }).timeout(10000);

  /**
   * the reads of the users notification run inside the request that wrote the users: they ask the primary, which has
   * every acknowledged write (a secondary may not have it yet), also the read of (the admins are not notified: nothing else is read)
   */
  it('should read on the primary the admins of the users notification', async () => {
    // stub: user2 is a admin, user1 loses the role (kept as a trace)
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'keep' } });
    stubAdminsRecords({
      user1: { id: 'user1', user: { id: 'user1', status: 'active' } },
      user2: { id: 'user2', user: { id: 'user2', status: 'active' } },
    });
    sinon.stub(DbOpsUtils, 'put').callsFake((config, id, changes) => ({
      status: 200,
      value: { id, user: { id, name: 'Jane Smith', status: changes['user.status'] } },
    }));
    sinon.stub(DbOpsUtils, 'updateManyReferences').callsFake((config, ref, referencedUser) => {
      return { status: 200, value: 1, ids: [referencedUser.id] };
    });

    // call: user2 changed, user1 lost the role
    const resModified = await AdminsReferencesService.notification(
      { serviceName: 'users', modified: [johnBrown] },
      _ctx
    );
    const resRemoved = await AdminsReferencesService.notification({ serviceName: 'users', removed: [janeSmith] }, _ctx);

    // check: done
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });

    // check: every read asked the primary (the admins of the users, by ids and by id)
    const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const byIDs = DbOpsUtils.getAllByIDs.args.map((args) => args[4]);
    const byID = DbOpsUtils.getOne.args.map((args) => args[4]);
    chai.expect(byIDs).to.deep.equal([readPrimary]);
    chai.expect(byID).to.deep.equal([readPrimary]);
  }).timeout(10000);

  /**
   * the failures of the users notification are returned (the notification can be processed again)
   */
  it('should return the failures of the users notification', async () => {
    // stub: every step fails, one after the other
    const stubAll = sinon.stub(DbOpsUtils, 'getAllByIDs').resolves(fail);
    const stubGet = sinon.stub(DbOpsUtils, 'getOne').resolves(fail);
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves(fail);
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(fail);
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences').resolves(fail);
    const stubDelete = sinon.stub(DbOpsUtils, 'delete').resolves(fail);
    const stubSettings = sinon.stub(SchoolsRest, 'getSettings').resolves(fail);
    const modified = { serviceName: 'users', modified: [janeSmith] };
    const removed = { serviceName: 'users', removed: [janeSmith] };
    const notify = (notification) => AdminsReferencesService.notification(notification, _ctx);

    // case: the existing admins can not be read
    chai.expect(await notify(modified)).to.deep.equal(fail);

    // case: a new admin can not be created
    stubAll.resolves({ status: 200, value: [] });
    chai.expect(await notify(modified)).to.deep.equal(fail);
    chai.expect(stubPost.callCount).to.equal(1);

    // case: the referenced user can not be changed
    stubAll.resolves({ status: 200, value: [{ id: 'user1', user: { id: 'user1', status: 'pending' } }] });
    chai.expect(await notify(modified)).to.deep.equal(fail);

    // case: the setting can not be read
    chai.expect(await notify(removed)).to.deep.equal(fail);

    // case: the admin can not be read
    stubSettings.resolves({ status: 200, value: { removedMembers: 'keep' } });
    chai.expect(await notify(removed)).to.deep.equal(fail);

    // case: an admin that never logged in can not be deleted
    stubGet.resolves({ status: 200, value: { id: 'user1', user: { id: 'user1', status: 'pending' } } });
    chai.expect(await notify(removed)).to.deep.equal(fail);
    chai.expect(stubDelete.callCount).to.equal(1);

    // case: the trace can not be written
    stubGet.resolves({ status: 200, value: { id: 'user1', user: { id: 'user1', status: 'active' } } });
    chai.expect(await notify(removed)).to.deep.equal(fail);
    chai.expect(stubPut.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a failure does not stop the users notification: the next users and the removed users of the school are still
   * done, and the first failure is returned at the end
   */
  it('should do the next users after a failure of the users notification', async () => {
    // stub: user1 and user2 have no admin yet (the one of user1 can not be created); user3 is a admin; the
    // setting keeps the traces
    stubAdminsRecords({ user3: { id: 'user3', user: { id: 'user3', status: 'active' } } });
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    const stubPost = sinon.stub(DbOpsUtils, 'post');
    stubPost.onFirstCall().resolves(fail);
    stubPost.onSecondCall().resolves({ status: 201, value: { id: 'user2', user: { id: 'user2' } } });
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'keep' } });
    const stubPut = sinon
      .stub(DbOpsUtils, 'put')
      .resolves({ status: 200, value: { id: 'user3', user: { id: 'user3' } } });

    // call: user1 and user2 got the role, user3 lost it
    const notification = { serviceName: 'users', added: [janeSmith, johnBrown], removed: [emilyClark] };
    const res = await AdminsReferencesService.notification(notification, _ctx);

    // check: the first failure is returned
    chai.expect(res).to.deep.equal(fail);

    // check: the admin of user2 is still created, the one of user3 is still kept as a trace
    chai.expect(stubPost.callCount).to.equal(2);
    chai.expect(stubPost.secondCall.args[1]).to.include({ id: 'user2' });
    chai.expect(stubPut.firstCall.args[1]).to.equal('user3');
  }).timeout(10000);

  /**
   * the notifications of the other services are ignored (no reference to them), an invalid one is refused
   */
  it('should ignore other services and refuse an invalid notification', async () => {
    // call: another service
    const res = await AdminsReferencesService.notification(
      { serviceName: 'locations', modified: [{ id: 'location1' }] },
      _ctx
    );
    chai.expect(res).to.deep.equal({ status: 200, value: false });

    // call: no service name
    const resInvalid = await AdminsReferencesService.notification({ modified: [{ id: 'user1' }] }, _ctx);
    chai.expect(resInvalid.status).to.equal(400);
    chai.expect(resInvalid.error.message).to.equal('Failed to validate schema. Error: "serviceName" is required');
  }).timeout(10000);
  /**
   * a school that fails does not stop the others: the user lost the admin role in two schools, the first one fails
   * (its setting can not be read), the second one is still done; the first failure is returned at the end
   */
  it('should do the next schools after a failure of the users notification', async () => {
    // stub: the setting of school1 fails, school2 keeps traces
    sinon
      .stub(SchoolsRest, 'getSettings')
      .callsFake((schoolID) => (schoolID === 'school1' ? fail : { status: 200, value: { removedMembers: 'keep' } }));
    stubAdminsRecords({ user1: { id: 'user1', user: { id: 'user1', status: 'active' } } });
    const stubPut = sinon.stub(DbOpsUtils, 'put').callsFake((config, id, changes) => ({
      status: 200,
      value: { id, user: { id, status: changes['user.status'] } },
    }));

    // call: the admin role removed in school1 and in school2
    const schools = [
      { id: 'school1', roles: ['admin'] },
      { id: 'school2', roles: ['admin'] },
    ];
    const notification = { serviceName: 'users', roleRemoved: [{ ...janeSmith, schools }] };
    const res = await AdminsReferencesService.notification(notification, _ctx);

    // check: the failure of school1 is returned, school2 was still done (its trace)
    chai.expect(res).to.deep.equal(fail);
    chai.expect(SchoolsRest.getSettings.args.map((args) => args[0])).to.deep.equal(['school1', 'school2']);
    chai.expect(stubPut.callCount).to.equal(1);
    chai.expect(stubPut.firstCall.args[2]['user.status']).to.equal('removed');
  }).timeout(10000);
});
