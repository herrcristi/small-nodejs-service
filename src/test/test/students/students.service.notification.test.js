const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const StudentsReferencesService = require('../../../services/students/students.references.service.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Students Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Students', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Database failure' } };

  // the users with the student role in the school, as notified by the users service
  const janeSmith = {
    id: 'user1',
    name: 'Jane Smith',
    type: 'user',
    status: 'active',
    email: 'jane.smith@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['student'] }],
  };
  const johnBrown = {
    id: 'user2',
    name: 'John Brown',
    type: 'user',
    status: 'active',
    email: 'john.brown@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['student'] }],
  };
  const emilyClark = {
    id: 'user3',
    name: 'Emily Clark',
    type: 'user',
    status: 'active',
    email: 'emily.clark@testdomain.test',
    modifiedCount: 4,
    schools: [{ id: 'school1', roles: ['student'] }],
  };
  const michaelDavis = {
    id: 'user4',
    name: 'Michael Davis',
    type: 'user',
    status: 'pending',
    email: 'michael.davis@testdomain.test',
    modifiedCount: 1,
    schools: [{ id: 'school1', roles: ['student'] }],
  };

  /**
   * the students records of the school (by id), read by getAllByIDs and getOne
   */
  const stubStudentsRecords = (students) => {
    sinon.stub(DbOpsUtils, 'getAllByIDs').callsFake((config, ids) => {
      const found = ids.filter((id) => students[id]);
      const records = found.map((id) => students[id]);
      return { status: 200, value: records };
    });
    sinon.stub(DbOpsUtils, 'getOne').callsFake((config, id) => {
      if (!students[id]) {
        return { status: 404, error: { message: 'Not found' } };
      }
      return { status: 200, value: students[id] };
    });
  };

  /**
   * the action of each event that was raised
   */
  const getEventsActions = () => EventsRest.raiseEventForObject.args.map((args) => args[1]);

  before(async function () {});

  beforeEach(async function () {
    // the events and the notifications of the students
    sinon.stub(EventsRest, 'raiseEventForObject');
    sinon.stub(StudentsRest, 'raiseNotification');
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the users with the student role: a new student is created; the referenced user of an existing one is updated (only
   * an older one): a trace is a student again (with an event); the trace of a user invited again is kept while the user
   * is pending (nothing is changed or notified until its first login)
   */
  it('should save the students of the users with the student role', async () => {
    // stub: user2 is a student, user3 a trace of a removed role, user4 a trace of a deleted account; user1 is new
    stubStudentsRecords({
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
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the new student, with its referenced user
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

    // check: the trace of user3 is a student again (an event)
    chai.expect(getEventsActions()).to.deep.equal(['post', 'restore']);

    // check: the changed students are notified (their referenced users user2 and user3 changed)
    const modified = StudentsRest.raiseNotification.args.filter((args) => args[0] === 'modified');
    const modifiedIDs = modified.map((args) => args[1][0].id);
    chai.expect(modifiedIDs).to.deep.equal(['user2', 'user3']);
  }).timeout(10000);

  /**
   * the users without the student role (keep setting): a student that never logged in leaves nothing; the others stay as
   * traces, removed (the role was removed) or deleted (the account was deleted), with an event; a trace is not changed
   */
  it('should keep the students of the removed users as traces', async () => {
    // stub: the setting keeps them; user3 is already a trace; user4 never logged in; there is no record of user5
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'keep' } });
    stubStudentsRecords({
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

    // call: user1 lost the role (roleRemoved), user2 deleted its account (removed), user3 lost it before
    const deletedAccount = { ...johnBrown, status: 'deleted' };
    const noRecord = { ...janeSmith, id: 'user5' };
    const notification = {
      serviceName: 'users',
      roleRemoved: [janeSmith, emilyClark, michaelDavis, noRecord],
      removed: [deletedAccount],
    };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the setting of the school
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(SchoolsRest.getSettings.firstCall.args[0]).to.equal('school1');

    // check: the one that never logged in is deleted
    chai.expect(stubDelete.callCount).to.equal(1);
    chai.expect(stubDelete.firstCall.args[1]).to.equal('user4');

    // check: the traces, only the status of the referenced user with its translations (the one that was already a
    // trace is not changed)
    const changesByID = Object.fromEntries(stubPut.args.map((args) => [args[1], args[2]]));
    chai.expect(Object.keys(changesByID)).to.have.members(['user1', 'user2']);
    chai.expect(changesByID.user1).to.deep.equal({
      'user.status': 'removed',
      '_lang_en.user.status': 'Removed',
      '_lang_ro.user.status': 'Eliminat',
    });
    chai.expect(changesByID.user2).to.deep.equal({
      'user.status': 'deleted',
      '_lang_en.user.status': 'Deleted',
      '_lang_ro.user.status': 'Șters',
    });
    chai.expect(getEventsActions()).to.have.members(['delete', 'remove', 'accountDeleted']);

    // check: the traces are notified (the groups and the schedules reference them)
    const modified = StudentsRest.raiseNotification.args.filter((args) => args[0] === 'modified');
    chai.expect(modified.map((args) => args[1][0].id)).to.have.members(['user1', 'user2']);
  }).timeout(10000);

  /**
   * the users without the student role (delete setting): the students are deleted (one that is not there is fine)
   */
  it('should delete the students of the removed users by the setting of the school', async () => {
    // stub: the setting deletes them; user2 has no record
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'delete' } });
    stubStudentsRecords({ user1: { id: 'user1', user: { id: 'user1', status: 'active' } } });
    const stubDelete = sinon.stub(DbOpsUtils, 'delete');
    stubDelete.resolves({ status: 200, value: { id: 'user1', user: { name: 'Jane Smith' } } });
    const stubPut = sinon.stub(DbOpsUtils, 'put');

    // call
    const notification = { serviceName: 'users', removed: [janeSmith, johnBrown] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: deleted, with the removed notification, no trace
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubDelete.callCount).to.equal(1);
    chai.expect(stubPut.callCount).to.equal(0);
    chai.expect(StudentsRest.raiseNotification.firstCall.args[0]).to.equal('removed');
  }).timeout(10000);

  /**
   * the reads of the users notification run inside the request that wrote the users: they ask the primary, which has
   * every acknowledged write (a secondary may not have it yet), also the read of the changed students before they are notified
   */
  it('should read on the primary the students of the users notification', async () => {
    // stub: user2 is a student, user1 loses the role (kept as a trace)
    sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { removedMembers: 'keep' } });
    stubStudentsRecords({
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
    const resModified = await StudentsReferencesService.notification(
      { serviceName: 'users', modified: [johnBrown] },
      _ctx
    );
    const resRemoved = await StudentsReferencesService.notification(
      { serviceName: 'users', removed: [janeSmith] },
      _ctx
    );

    // check: done
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });

    // check: every read asked the primary (the students of the users, by ids and by id)
    const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const byIDs = DbOpsUtils.getAllByIDs.args.map((args) => args[4]);
    const byID = DbOpsUtils.getOne.args.map((args) => args[4]);
    chai.expect(byIDs).to.deep.equal([readPrimary, readPrimary]);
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
    const notify = (notification) => StudentsReferencesService.notification(notification, _ctx);

    // case: the existing students can not be read
    chai.expect(await notify(modified)).to.deep.equal(fail);

    // case: a new student can not be created
    stubAll.resolves({ status: 200, value: [] });
    chai.expect(await notify(modified)).to.deep.equal(fail);
    chai.expect(stubPost.callCount).to.equal(1);

    // case: the referenced user can not be changed
    stubAll.resolves({ status: 200, value: [{ id: 'user1', user: { id: 'user1', status: 'pending' } }] });
    chai.expect(await notify(modified)).to.deep.equal(fail);

    // case: the changed students can not be read to notify them
    stubUpdateReferences.resolves({ status: 200, value: 1, ids: ['user1'] });
    stubAll.onCall(stubAll.callCount + 1).resolves(fail);
    chai.expect(await notify(modified)).to.deep.equal(fail);

    // case: the setting can not be read
    chai.expect(await notify(removed)).to.deep.equal(fail);

    // case: the student can not be read
    stubSettings.resolves({ status: 200, value: { removedMembers: 'keep' } });
    chai.expect(await notify(removed)).to.deep.equal(fail);

    // case: a student that never logged in can not be deleted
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
    // stub: user1 and user2 have no student yet (the one of user1 can not be created); user3 is a student; the
    // setting keeps the traces
    stubStudentsRecords({ user3: { id: 'user3', user: { id: 'user3', status: 'active' } } });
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
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the first failure is returned
    chai.expect(res).to.deep.equal(fail);

    // check: the student of user2 is still created, the one of user3 is still kept as a trace
    chai.expect(stubPost.callCount).to.equal(2);
    chai.expect(stubPost.secondCall.args[1]).to.include({ id: 'user2' });
    chai.expect(stubPut.firstCall.args[1]).to.equal('user3');
  }).timeout(10000);

  /**
   * classes notification: a modified class is updated where it is referenced, a deleted class leaves the students
   */
  it('should follow the classes in the students', async () => {
    // stub
    const stubUpdateReferences = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .resolves({ status: 200, value: 1, ids: ['user1'] });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });

    // call
    const mathematics = {
      id: 'class1',
      name: 'Mathematics',
      type: 'class',
      status: 'active',
      modifiedCount: 3,
      extra: 1,
    };
    const physics = { id: 'class2', name: 'Physics', type: 'class' };
    const notification = { serviceName: 'classes', modified: [mathematics], removed: [physics] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the referenced class (only its fields), the removed class
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubUpdateReferences.firstCall.args[1].fieldName).to.equal('classes[]');
    chai.expect(stubUpdateReferences.firstCall.args[2]).to.not.have.property('extra');
    chai.expect(stubRemove.firstCall.args[1].fieldName).to.equal('classes[]');
    chai.expect(stubRemove.firstCall.args[2]).to.deep.equal({ id: 'class2' });

    // check: a class can have very many students, their ids are not asked
    chai.expect(stubUpdateReferences.firstCall.args[4]).to.deep.equal({ withoutIDs: true });
    chai.expect(stubRemove.firstCall.args[4]).to.deep.equal({ withoutIDs: true });

    // case: only one kind of change
    const resRemoved = await StudentsReferencesService.notification(
      { serviceName: 'classes', removed: [physics] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });
    const resModified = await StudentsReferencesService.notification(
      { serviceName: 'classes', modified: [mathematics] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });

    // case: failures
    stubRemove.resolves(fail);
    chai.expect(await StudentsReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    stubUpdateReferences.resolves(fail);
    chai.expect(await StudentsReferencesService.notification(notification, _ctx)).to.deep.equal(fail);

    // case: no school
    const resNoTenant = await StudentsReferencesService.notification(notification, { ..._ctx, tenantID: undefined });
    chai.expect(resNoTenant.status).to.equal(400);
  }).timeout(10000);

  /**
   * a failure does not stop the classes notification: the next classes and the deleted classes are still done, and
   * the first failure is returned at the end
   */
  it('should do the next classes after a failure of the classes notification', async () => {
    // stub: the referenced class1 can not be updated
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences');
    stubUpdateReferences.onFirstCall().resolves(fail);
    stubUpdateReferences.onSecondCall().resolves({ status: 200, value: 1, ids: ['user1'] });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });

    // call: class1 and class2 changed, class3 was deleted
    const mathematics = { id: 'class1', name: 'Mathematics', modifiedCount: 3 };
    const physics = { id: 'class2', name: 'Physics', modifiedCount: 2 };
    const chemistry = { id: 'class3', name: 'Chemistry' };
    const notification = { serviceName: 'classes', modified: [mathematics, physics], removed: [chemistry] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the first failure is returned, class2 and class3 are still done
    chai.expect(res).to.deep.equal(fail);
    chai.expect(stubUpdateReferences.secondCall.args[2].id).to.equal('class2');
    chai.expect(stubRemove.firstCall.args[2].id).to.equal('class3');
  }).timeout(10000);

  /**
   * groups notification (the resync service could not be called): the ids of the students of the group are read, the
   * notification does not have them; the group is added to these students, removed from the others, and where it is
   * referenced it is updated; a deleted group is removed from all the students
   */
  it('should follow the groups of the students', async () => {
    // stub
    const stubAdd = sinon.stub(DbOpsUtils, 'addManyReferences').resolves({ status: 200, value: 1 });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });
    const stubUpdateReferences = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .resolves({ status: 200, value: 1, ids: ['user1'] });

    // stub: the students of the groups, as the groups service has them now
    const studentsOfGroups = { group1: [{ id: 'user1' }, { id: 'user2' }], group2: [] };
    const stubGroups = sinon.stub(GroupsRest, 'getAllByIDs').callsFake(([id]) => {
      return { status: 200, value: studentsOfGroups[id] ? [{ students: studentsOfGroups[id] }] : [] };
    });

    // call: the first one has students, the second one has none anymore, the third one was deleted
    const chess = { id: 'group1', name: 'Group A', status: 'active', modifiedCount: 2 };
    const empty = { id: 'group2', name: 'Group A B', status: 'active', modifiedCount: 5 };
    const deleted = { id: 'group3', name: 'Group A C' };
    const notification = { serviceName: 'groups', added: [chess], modified: [empty], removed: [deleted] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: only the ids of the students are read, on the primary
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    chai.expect(stubGroups.args).to.deep.equal([
      [['group1'], { _id: 0, 'students.id': 1 }, _ctx, readOptions],
      [['group2'], { _id: 0, 'students.id': 1 }, _ctx, readOptions],
    ]);

    // check: added to its students, removed from the others, updated where it is referenced
    chai.expect(stubAdd.args.map(([, ids, ref, objInfo]) => [ids, ref.fieldName, objInfo])).to.deep.equal([
      [['user1', 'user2'], 'groups[]', chess],
      [[], 'groups[]', empty],
    ]);
    chai.expect(stubUpdateReferences.callCount).to.equal(2);

    // check: the deleted one is removed from all
    chai.expect(stubRemove.args.map(([, , objInfo, , options]) => [objInfo, options])).to.deep.equal([
      [{ id: 'group1' }, { filter: { id: { $nin: ['user1', 'user2'] } } }],
      [{ id: 'group2' }, { filter: { id: { $nin: [] } } }],
      [{ id: 'group3' }, undefined],
    ]);

    // case: only one kind of change
    const resRemoved = await StudentsReferencesService.notification(
      { serviceName: 'groups', removed: [deleted] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });
    const resModified = await StudentsReferencesService.notification(
      { serviceName: 'groups', modified: [chess] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });

    // case: the group was deleted before its students are read: nothing is written, its delete is notified too
    const getWrites = () => stubAdd.callCount + stubRemove.callCount + stubUpdateReferences.callCount;
    const writesCount = getWrites();
    const resDeleted = await StudentsReferencesService.notification(
      { serviceName: 'groups', modified: [deleted] },
      _ctx
    );
    chai.expect(resDeleted).to.deep.equal({ status: 200, value: true });
    chai.expect(getWrites()).to.equal(writesCount);

    // case: failures (the calls so far: 5 removals)
    stubRemove.onCall(5).resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'groups', removed: [deleted] }, _ctx))
      .to.deep.equal(fail);
    stubUpdateReferences.resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'groups', modified: [empty] }, _ctx))
      .to.deep.equal(fail);
    stubRemove.resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'groups', modified: [chess] }, _ctx))
      .to.deep.equal(fail);
    stubAdd.resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'groups', modified: [chess] }, _ctx))
      .to.deep.equal(fail);
    const addsCount = stubAdd.callCount;
    stubGroups.returns(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'groups', modified: [chess] }, _ctx))
      .to.deep.equal(fail);
    chai.expect(stubAdd.callCount).to.equal(addsCount);

    // case: no school
    const resNoTenant = await StudentsReferencesService.notification(notification, { ..._ctx, tenantID: undefined });
    chai.expect(resNoTenant.status).to.equal(400);
  }).timeout(10000);

  /**
   * schedules notification: a schedule is added to the students it lists, removed from the others, and where it is
   * referenced it is updated; a deleted schedule is removed from all the students
   */
  it('should follow the schedules of the students', async () => {
    // stub
    const stubAdd = sinon.stub(DbOpsUtils, 'addManyReferences').resolves({ status: 200, value: 1 });
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });
    const stubUpdateReferences = sinon
      .stub(DbOpsUtils, 'updateManyReferences')
      .resolves({ status: 200, value: 1, ids: ['user1'] });

    // call: the first one lists its students, the second one is only referenced, the third one was deleted
    const listed = {
      id: 'schedule1',
      name: 'Mathematics Monday',
      status: 'active',
      modifiedCount: 2,
      students: [{ id: 'user1' }, { id: 'user2' }],
    };
    const referencedOnly = { id: 'schedule2', name: 'Mathematics Monday B', status: 'active', modifiedCount: 5 };
    const deleted = { id: 'schedule3', name: 'Mathematics Monday C' };
    const notification = { serviceName: 'schedules', added: [listed], modified: [referencedOnly], removed: [deleted] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: added to its students, removed from the others, where it is referenced (only its referenced fields)
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(stubAdd.callCount).to.equal(1);
    chai.expect(stubAdd.firstCall.args[1]).to.deep.equal(['user1', 'user2']);
    chai.expect(stubAdd.firstCall.args[2].fieldName).to.equal('schedules[]');
    chai.expect(stubAdd.firstCall.args[3]).to.not.have.property('students');
    chai.expect(stubRemove.firstCall.args[2]).to.deep.equal({ id: 'schedule1' });
    chai.expect(stubRemove.firstCall.args[4]).to.deep.equal({ filter: { id: { $nin: ['user1', 'user2'] } } });
    chai.expect(stubUpdateReferences.callCount).to.equal(2);

    // check: the deleted one, from all
    chai.expect(stubRemove.secondCall.args[2]).to.deep.equal({ id: 'schedule3' });
    chai.expect(stubRemove.secondCall.args[4]).to.equal(undefined);

    // case: only one kind of change
    const resRemoved = await StudentsReferencesService.notification(
      { serviceName: 'schedules', removed: [deleted] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: true });
    const resModified = await StudentsReferencesService.notification(
      { serviceName: 'schedules', modified: [listed] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: true });

    // case: failures (the calls so far: 4 removals)
    stubRemove.onCall(4).resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'schedules', removed: [deleted] }, _ctx))
      .to.deep.equal(fail);
    stubUpdateReferences.resolves(fail);
    chai
      .expect(
        await StudentsReferencesService.notification({ serviceName: 'schedules', modified: [referencedOnly] }, _ctx)
      )
      .to.deep.equal(fail);
    stubRemove.resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'schedules', modified: [listed] }, _ctx))
      .to.deep.equal(fail);
    stubAdd.resolves(fail);
    chai
      .expect(await StudentsReferencesService.notification({ serviceName: 'schedules', modified: [listed] }, _ctx))
      .to.deep.equal(fail);

    // case: no school
    const resNoTenant = await StudentsReferencesService.notification(notification, { ..._ctx, tenantID: undefined });
    chai.expect(resNoTenant.status).to.equal(400);
  }).timeout(10000);

  /**
   * the notifications of the other services are ignored (no reference to them), an invalid one is refused
   */
  it('should ignore other services and refuse an invalid notification', async () => {
    // call: another service
    const res = await StudentsReferencesService.notification(
      { serviceName: 'locations', modified: [{ id: 'location1' }] },
      _ctx
    );
    chai.expect(res).to.deep.equal({ status: 200, value: false });

    // call: no service name
    const resInvalid = await StudentsReferencesService.notification({ modified: [{ id: 'user1' }] }, _ctx);
    chai.expect(resInvalid.status).to.equal(400);
    chai.expect(resInvalid.error.message).to.equal('Failed to validate schema. Error: "serviceName" is required');
  }).timeout(10000);
  /**
   * a school that fails does not stop the others: the user lost the student role in two schools, the first one fails
   * (its setting can not be read), the second one is still done; the first failure is returned at the end
   */
  it('should do the next schools after a failure of the users notification', async () => {
    // stub: the setting of school1 fails, school2 keeps traces
    sinon
      .stub(SchoolsRest, 'getSettings')
      .callsFake((schoolID) => (schoolID === 'school1' ? fail : { status: 200, value: { removedMembers: 'keep' } }));
    stubStudentsRecords({ user1: { id: 'user1', user: { id: 'user1', status: 'active' } } });
    const stubPut = sinon.stub(DbOpsUtils, 'put').callsFake((config, id, changes) => ({
      status: 200,
      value: { id, user: { id, status: changes['user.status'] } },
    }));

    // call: the student role removed in school1 and in school2
    const schools = [
      { id: 'school1', roles: ['student'] },
      { id: 'school2', roles: ['student'] },
    ];
    const notification = { serviceName: 'users', roleRemoved: [{ ...janeSmith, schools }] };
    const res = await StudentsReferencesService.notification(notification, _ctx);

    // check: the failure of school1 is returned, school2 was still done (its trace)
    chai.expect(res).to.deep.equal(fail);
    chai.expect(SchoolsRest.getSettings.args.map((args) => args[0])).to.deep.equal(['school1', 'school2']);
    chai.expect(stubPut.callCount).to.equal(1);
    chai.expect(stubPut.firstCall.args[2]['user.status']).to.equal('removed');
  }).timeout(10000);
});
