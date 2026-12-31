const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const UsersAuthReferencesService = require('../../../services/users-auth/users-auth.references.service.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the logins: the ones of the deleted users are removed, and how its work ends; it is also tested with
 * the database (functional.resync.test.js)
 */
describe('Resync Users Auth', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'portal' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  const getLogin = (userID) => ({ id: `${userID}@testdomain.test`, userID });
  const resyncUsers = async (referenceIDs, putJob) => {
    const referencesInfo = { referenceServiceName: 'users', referenceIDs };
    return await TestsUtils.resync(UsersAuthReferencesService, referencesInfo, _ctx, putJob);
  };
  const resyncAll = async (putJob) => await TestsUtils.resync(UsersAuthReferencesService, {}, _ctx, putJob);

  let usersIDs = []; // the users of the users service
  let chunks = []; // the logins of the database, as they are read

  before(async function () {});

  beforeEach(async function () {
    usersIDs = ['jane', 'john', 'david'];
    chunks = [[getLogin('jane'), getLogin('emily')], [getLogin('john')], [getLogin('oliver'), getLogin('mary')]];

    // the users service
    const getUsers = async (ids) => ({
      status: 200,
      value: ids.filter((id) => usersIDs.includes(id)).map((id) => ({ id })),
    });
    sinon.stub(UsersRest, 'getAllByIDs').callsFake(getUsers);

    // the database of the logins
    sinon.stub(DbOpsUtils, 'enumAll').callsFake(async () => ({ status: 200, value: chunks.shift() || [] }));
    const deleteAll = async (config, { filter }) => ({ status: 200, value: filter.userID.$in.length });
    sinon.stub(DbOpsUtils, 'deleteAll').callsFake(deleteAll);
    sinon.stub(UsersAuthSessionsService, 'endAll').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  const getEnded = () => UsersAuthSessionsService.endAll.args.map(([userID]) => userID);
  const getDeleted = () => DbOpsUtils.deleteAll.args.map(([, { filter }]) => filter);

  /**
   * the notification of some users was lost: only the ones that do not exist anymore lose their login
   */
  it('should remove the logins of the deleted users', async () => {
    const res = await resyncUsers(['jane', 'emily', 'john', 'oliver']);
    chai.expect(res).to.deep.equal({ state: 'success', count: 2, updatesCount: 1 });

    // the users that were just deleted, or just created, may not be on a secondary yet
    const read = [['jane', 'emily', 'john', 'oliver'], { _id: 0, id: 1 }, sinon.match(_ctx), readPrimary];
    sinon.assert.calledOnceWithExactly(UsersRest.getAllByIDs, ...read);

    // the sessions are ended before the logins are deleted
    chai.expect(getEnded()).to.deep.equal(['emily', 'oliver']);
    chai.expect(getDeleted()).to.deep.equal([{ userID: { $in: ['emily', 'oliver'] } }]);
    chai.expect(UsersAuthSessionsService.endAll.lastCall.calledBefore(DbOpsUtils.deleteAll.firstCall)).to.equal(true);
  }).timeout(10000);

  /**
   * the users still exist (they were only changed): nothing is deleted
   */
  it('should keep the logins of the other users', async () => {
    const res = await resyncUsers(['jane', 'john']);
    chai.expect(res).to.deep.equal({ state: 'success', count: 0, updatesCount: 1 });
    chai.expect(getEnded()).to.deep.equal([]);
    chai.expect(getDeleted()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * the regular resync goes through all the logins; the users are read after their logins: the user of a login that is
   * created meanwhile already exists
   */
  it('should go through all the logins', async () => {
    const res = await resyncAll();
    chai.expect(res).to.deep.equal({ state: 'success', count: 3, updatesCount: 3 });
    chai.expect(getEnded()).to.deep.equal(['emily', 'oliver', 'mary']);
    chai.expect(getDeleted()).to.deep.equal([{ userID: { $in: ['emily'] } }, { userID: { $in: ['oliver', 'mary'] } }]);

    chai.expect(DbOpsUtils.enumAll.args.map(([, , , , options]) => options)).to.deep.equal(Array(4).fill(readPrimary));
    chai.expect(DbOpsUtils.enumAll.firstCall.calledBefore(UsersRest.getAllByIDs.firstCall)).to.equal(true);
  }).timeout(10000);

  /**
   * the sessions of a user can not be ended: its login stays, so the next resync finds it again; the other ones are
   * still done
   */
  it('should keep the login when its sessions are not ended', async () => {
    UsersAuthSessionsService.endAll.withArgs('emily').resolves(error);
    const res = await resyncUsers(['emily', 'oliver']);
    chai.expect(res.state).to.equal('failed');
    chai.expect(getEnded()).to.deep.equal(['emily', 'oliver']);
    chai.expect(getDeleted()).to.deep.equal([{ userID: { $in: ['oliver'] } }]);
  }).timeout(10000);

  /**
   * a read or a delete that fails: the job is failed (it is done again later); above all, no login is deleted when the
   * users can not be read
   */
  it('should fail when the users or the logins fail', async () => {
    // the users can not be read
    UsersRest.getAllByIDs.resolves(error);
    chai.expect((await resyncUsers(['emily'])).state).to.equal('failed');
    chai.expect((await resyncAll()).state).to.equal('failed');
    chai.expect(getEnded()).to.deep.equal([]);
    chai.expect(getDeleted()).to.deep.equal([]);

    // the logins can not be deleted
    UsersRest.getAllByIDs.resolves({ status: 200, value: [] });
    DbOpsUtils.deleteAll.resolves(error);
    chai.expect((await resyncUsers(['emily'])).state).to.equal('failed');

    // the logins can not be read
    DbOpsUtils.enumAll.resolves(error);
    chai.expect((await resyncAll()).state).to.equal('failed');

    // it throws
    DbOpsUtils.enumAll.rejects(new Error('Failed'));
    chai.expect((await resyncAll()).state).to.equal('failed');
  }).timeout(10000);

  /**
   * the job was cancelled: the next logins are not read
   */
  it('should stop when the job was cancelled', async () => {
    const res = await resyncAll(async () => cancelled);
    chai.expect(res.updatesCount).to.equal(1);
    chai.expect(DbOpsUtils.enumAll.callCount).to.equal(1);
    chai.expect(getEnded()).to.deep.equal(['emily']);
  }).timeout(10000);
});
