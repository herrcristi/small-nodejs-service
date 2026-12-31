const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const AdminsRest = require('../../../services/rest/admins.rest.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const AdminsConstants = require('../../../services/admins/admins.constants.js');
const AdminsReferencesService = require('../../../services/admins/admins.references.service.js');
const ProfessorsConstants = require('../../../services/professors/professors.constants.js');
const ProfessorsReferencesService = require('../../../services/professors/professors.references.service.js');
const StudentsConstants = require('../../../services/students/students.constants.js');
const StudentsReferencesService = require('../../../services/students/students.references.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the users of the students, professors and admins: which ones are different, and how its work ends; what
 * it updates is tested with the database (functional.resync.test.js)
 */
describe('Resync Users', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
  const none = { status: 200, value: [] };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  // the services that follow the users of a role
  const targets = [
    { name: 'students', role: 'student', constants: StudentsConstants, service: StudentsReferencesService },
    { name: 'professors', role: 'professor', constants: ProfessorsConstants, service: ProfessorsReferencesService },
    { name: 'admins', role: 'admin', constants: AdminsConstants, service: AdminsReferencesService },
  ];

  // a user with these roles in the school, and with another role in another school
  const getUser = (id, roles, info) => {
    const schools = [
      { id: 'school2', roles: ['student', 'professor', 'admin'] },
      { id: 'school1', roles },
    ];
    const email = `${id}@testdomain.test`;
    const user = { id, name: id, type: 'user', status: 'active', email, createdTimestamp: 't1', modifiedCount: 3 };
    return { ...user, schools, ...info };
  };

  // the student (professor, admin) of a user, with its user as it was before
  const getTarget = (user, info) => {
    const { schools, ...referencedUser } = user;
    return { id: user.id, type: 'type', user: { ...referencedUser, ...info } };
  };

  const getIDs = (objs) => objs.map(({ id }) => id);
  const resyncUsers = async (service, referenceIDs, putJob) => {
    return await TestsUtils.resync(service, { referenceServiceName: 'users', referenceIDs }, _ctx, putJob);
  };

  let targetsInDb = []; // the students (professors, admins) of the school
  let users = []; // the users of the users service
  let settings = null;

  before(async function () {});

  beforeEach(async function () {
    targetsInDb = [];
    users = [];
    settings = { removedMembers: 'keep' };

    // the users service
    const getUsers = async (ids) => ({ status: 200, value: users.filter(({ id }) => ids.includes(id)) });
    sinon.stub(UsersRest, 'getAllByIDs').callsFake(getUsers);
    sinon.stub(UsersRest, 'enumAll').resolves(none);
    sinon.stub(SchoolsRest, 'getSettings').callsFake(async () => ({ status: 200, value: settings }));

    // the database of the service
    const getTargets = async (config, ids) => ({
      status: 200,
      value: targetsInDb.filter(({ id }) => ids.includes(id)),
    });
    const getOne = async (config, id) => ({ status: 200, value: targetsInDb.find((target) => target.id === id) });
    const update = async (config, ref, { id }) => ({ status: 200, value: 1, ids: [id] });
    sinon.stub(DbOpsUtils, 'getAllByIDs').callsFake(getTargets);
    sinon.stub(DbOpsUtils, 'getOne').callsFake(getOne);
    sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    sinon.stub(DbOpsUtils, 'post').callsFake(async (config, objInfo) => ({ status: 201, value: objInfo }));
    sinon.stub(DbOpsUtils, 'updateManyReferences').callsFake(update);
    sinon.stub(DbOpsUtils, 'put').callsFake(async (config, id) => ({ status: 200, value: { id, user: { id } } }));
    sinon.stub(DbOpsUtils, 'delete').callsFake(async (config, id) => ({ status: 200, value: { id, user: { id } } }));

    // the other services
    sinon.stub(EventsRest, 'raiseEventForObject').resolves({ status: 201 });
    for (const rest of [StudentsRest, ProfessorsRest, AdminsRest]) {
      sinon.stub(rest, 'raiseNotification').resolves({ status: 200, value: true });
    }

    // the school has no classes, no groups and no schedules (resync.classes.test.js,
    // students.references.service.resync.test.js, resync.schedules.test.js)
    for (const rest of [ClassesRest, GroupsRest, SchedulesRest]) {
      sinon.stub(rest, 'enumAll').resolves(none);
    }
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the ids of what was written: { created, updated, traces, deleted }
   */
  const getWrites = () => ({
    created: DbOpsUtils.post.args.map(([, { id }]) => id),
    updated: DbOpsUtils.updateManyReferences.args.map(([, , { id }]) => id),
    traces: DbOpsUtils.put.args.map(([, id, objInfo]) => [id, objInfo['user.status']]),
    deleted: DbOpsUtils.delete.args.map(([, id]) => id),
  });

  /**
   * only the ones that are different from their user are written, and each one as the notification of its user does it
   */
  it('should update the ones that are different from their user', async () => {
    for (const { name, role, service } of targets) {
      sinon.resetHistory();
      const same = getUser('same', [role]);
      const counted = getUser('counted', [role]);
      const renamed = getUser('renamed', [role], { name: 'Jane', modifiedCount: 4 });
      const back = getUser('back', [role], { modifiedCount: 5 });
      const invited = getUser('invited', [role], { status: 'pending', modifiedCount: 5 });
      const left = getUser('left', ['other']);
      const trace = getUser('trace', []);
      const deleted = getUser('deleted', [role]);
      const deletedTrace = getUser('deletedTrace', [role]);
      const unused = getUser('unused', [role], { status: 'pending' });
      users = [getUser('new', [role]), same, counted, renamed, back, invited, left, trace, getUser('never', [])];
      targetsInDb = [
        getTarget(same),
        getTarget(counted, { modifiedCount: 1 }), // its school was renamed: no field that is kept here was changed
        getTarget(renamed, { name: 'Janet', modifiedCount: 3 }),
        getTarget(back, { status: 'removed', modifiedCount: 3 }), // it got the role again
        getTarget(invited, { status: 'deleted', modifiedCount: 3 }), // invited again: it is kept until the first login
        getTarget(left),
        getTarget(trace, { status: 'removed' }),
        getTarget(deleted),
        getTarget(deletedTrace, { status: 'deleted' }),
        getTarget(unused), // the invitation expired
      ];

      // call
      const res = await resyncUsers(service, [...getIDs(users), 'deleted', 'deletedTrace', 'unused']);
      chai.expect(res, name).to.deep.equal({ state: 'success', count: 6, updatesCount: 1 });

      // check
      chai.expect(getWrites(), name).to.deep.equal({
        created: ['new'],
        updated: ['renamed', 'back'],
        traces: [
          ['left', 'removed'],
          ['deleted', 'deleted'],
        ],
        deleted: ['unused'],
      });
      const events = EventsRest.raiseEventForObject.args.map(([serviceName, action, { id }]) => [
        serviceName,
        action,
        id,
      ]);
      chai.expect(events, name).to.deep.equal([
        [name, 'post', 'new'],
        [name, 'restore', 'back'],
        [name, 'remove', 'left'],
        [name, 'accountDeleted', 'deleted'],
        [name, 'delete', 'unused'],
      ]);

      // the users are read with their roles, on the primary
      const [, projection, , options] = UsersRest.getAllByIDs.firstCall.args;
      chai.expect(projection, name).to.include({ id: 1, name: 1, status: 1, 'schools.id': 1, 'schools.roles': 1 });
      chai.expect(options, name).to.deep.equal(readPrimary);
      chai.expect(DbOpsUtils.getAllByIDs.firstCall.args[4], name).to.deep.equal(readPrimary);
    }
  }).timeout(10000);

  /**
   * the setting of the school: the removed ones are deleted, and not kept as traces
   */
  it('should delete the removed ones by the setting of the school', async () => {
    settings = { removedMembers: 'delete' };
    for (const { name, role, service } of targets) {
      sinon.resetHistory();
      targetsInDb = [getTarget(getUser('left', [role])), getTarget(getUser('deleted', [role]))];
      users = [getUser('left', [])];

      const res = await resyncUsers(service, ['left', 'deleted']);
      chai.expect(res, name).to.deep.equal({ state: 'success', count: 2, updatesCount: 1 });
      const writes = { created: [], updated: [], traces: [], deleted: ['left', 'deleted'] };
      chai.expect(getWrites(), name).to.deep.equal(writes);
    }
  }).timeout(10000);

  /**
   * all of them: first the ones of the service, some at a time, then the users that have the role and are missing here
   */
  it('should resync the users of all of them', async () => {
    for (const { name, role, constants, service } of targets) {
      sinon.resetHistory();
      const { ResyncUsersChunkSize } = constants;
      const allUsers = Array.from({ length: ResyncUsersChunkSize + 1 }, (_, i) => getUser(`user${i}`, [role]));
      const renamed = { ...allUsers[1], name: 'Jane', modifiedCount: 4 };
      targetsInDb = allUsers.map((user) => getTarget(user));
      users = [allUsers[0], renamed, ...allUsers.slice(2), getUser('missing', [role]), getUser('other', [])];

      // stub: a full chunk and one more
      const isAll = sinon.match(({ filter }) => !Object.keys(filter).length);
      const stubTargets = DbOpsUtils.enumAll.withArgs(sinon.match.any, isAll);
      stubTargets.onCall(0).resolves({ status: 200, value: targetsInDb.slice(0, ResyncUsersChunkSize) });
      stubTargets.onCall(1).resolves({ status: 200, value: targetsInDb.slice(ResyncUsersChunkSize) });
      stubTargets.onCall(2).resolves(none);
      UsersRest.enumAll.onCall(0).resolves({ status: 200, value: allUsers.slice(0, ResyncUsersChunkSize) });
      UsersRest.enumAll.onCall(1).resolves({ status: 200, value: [{ id: 'missing' }, { id: 'other' }] });
      UsersRest.enumAll.onCall(2).resolves(none);

      // call
      const res = await TestsUtils.resync(service, {}, _ctx);
      chai.expect([res.state, res.count], name).to.deep.equal(['success', 2]);
      const writes = { created: ['missing'], updated: ['user1'], traces: [], deleted: [] };
      chai.expect(getWrites(), name).to.deep.equal(writes);

      // only their ids are read, some at a time, on the primary
      const options = { chunkSize: ResyncUsersChunkSize, ...readPrimary };
      const [config, filter, , , targetsOptions] = stubTargets.firstCall.args;
      chai.expect(config.serviceName).to.equal(name);
      chai.expect(filter, name).to.deep.equal({ filter: {}, projection: { _id: 0, id: 1 } });
      chai.expect(targetsOptions, name).to.deep.equal(options);
      const [query, , , usersOptions] = UsersRest.enumAll.firstCall.args;
      chai.expect(query, name).to.equal(`schools.id=school1&schools.roles=${role}&projection=id`);
      chai.expect(usersOptions, name).to.deep.equal(options);

      stubTargets.reset();
      UsersRest.enumAll.reset();
      UsersRest.enumAll.resolves(none);
    }
  }).timeout(10000);

  /**
   * the notification of a new user and a resync can create the same one: the second one is not a failure
   */
  it('should accept the one that was created meanwhile', async () => {
    users = [getUser('new', ['student', 'professor', 'admin'])];
    DbOpsUtils.post.resolves({ status: 409, error: { message: 'Duplicate' } });
    for (const { name, service } of targets) {
      chai.expect((await resyncUsers(service, ['new'])).state, name).to.equal('success');
    }
  }).timeout(10000);

  /**
   * a failure of the changed ones does not stop the removed ones; the job shows the failure
   */
  it('should do the removed ones after a failure', async () => {
    for (const { name, role, service } of targets) {
      sinon.resetHistory();
      users = [getUser('new', [role]), getUser('left', [])];
      targetsInDb = [getTarget(getUser('left', [role]))];
      DbOpsUtils.post.resolves(error);

      const res = await resyncUsers(service, ['new', 'left']);
      chai.expect(res.state, name).to.equal('failed');
      chai.expect(getWrites().traces, name).to.deep.equal([['left', 'removed']]);
    }
  }).timeout(10000);

  /**
   * when something can not be read nobody is taken for a removed one
   */
  it('should fail when the users can not be read', async () => {
    const someReads = [
      [DbOpsUtils, 'getAllByIDs'],
      [UsersRest, 'getAllByIDs'],
      [SchoolsRest, 'getSettings'],
    ];
    const allReads = [
      [DbOpsUtils, 'enumAll'],
      [UsersRest, 'enumAll'],
    ];
    for (const { name, role, service } of targets) {
      targetsInDb = [getTarget(getUser('left', [role]))];
      for (const [reads, referencesInfo] of [
        [someReads, { referenceServiceName: 'users', referenceIDs: ['left'] }],
        [allReads, {}],
      ]) {
        for (const [service_, fn] of reads) {
          sinon.resetHistory();
          const previous = service_[fn];
          service_[fn] = sinon.stub().resolves(error);
          const res = await TestsUtils.resync(service, referencesInfo, _ctx);
          service_[fn] = previous;
          chai.expect(res.state, `${name} ${fn}`).to.equal('failed');
          const writes = { created: [], updated: [], traces: [], deleted: [] };
          chai.expect(getWrites(), `${name} ${fn}`).to.deep.equal(writes);
        }
      }
    }
  }).timeout(10000);

  /**
   * the job was cancelled: the next ones are not done, also not the other references
   */
  it('should stop when the job is cancelled', async () => {
    for (const { name, role, constants, service } of targets) {
      sinon.resetHistory();
      const { ResyncUsersChunkSize } = constants;
      users = Array.from({ length: ResyncUsersChunkSize + 1 }, (_, i) => getUser(`user${i}`, [role]));
      targetsInDb = users.map((user) => getTarget(user));

      // some users
      await resyncUsers(service, getIDs(users), async () => cancelled);
      chai.expect(UsersRest.getAllByIDs.callCount, name).to.equal(1);

      // all of them, then the missing ones
      DbOpsUtils.enumAll.resolves({ status: 200, value: targetsInDb.slice(0, 1) });
      await TestsUtils.resync(service, {}, _ctx, async () => cancelled);
      chai.expect(UsersRest.enumAll.callCount, name).to.equal(0);
      DbOpsUtils.enumAll.resolves(none);
      UsersRest.enumAll.resolves({ status: 200, value: users.slice(0, 1) });
      await TestsUtils.resync(service, {}, _ctx, async () => cancelled);
      chai.expect(UsersRest.enumAll.callCount, name).to.equal(1);
      chai.expect(ClassesRest.enumAll.callCount + SchedulesRest.enumAll.callCount, name).to.equal(0);
      UsersRest.enumAll.resolves(none);
    }
  }).timeout(10000);

  /**
   * the users service is stopped: the other references are still updated, and the job shows the failure
   */
  it('should resync the other references after a failure of the users', async () => {
    UsersRest.enumAll.resolves(error);
    for (const { name, service } of targets.filter((target) => target.name !== 'admins')) {
      sinon.resetHistory();
      chai.expect((await TestsUtils.resync(service, {}, _ctx)).state, name).to.equal('failed');
      chai.expect([ClassesRest.enumAll.called, SchedulesRest.enumAll.called], name).to.deep.equal([true, true]);
    }
  }).timeout(10000);
});
