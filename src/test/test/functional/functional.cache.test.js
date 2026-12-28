const sinon = require('sinon');
const chai = require('chai');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const DbChangeStreamUtils = require('../../../core/utils/db-change-stream.utils.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const CacheService = require('../../../services/cache/cache.service.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const UsersService = require('../../../services/users/users.service.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthSessionsDatabase = require('../../../services/users-auth/users-auth.sessions.database.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the cache of the sessions and of the users, with the change stream of the database: only a replica set has change
 * streams (also one with a single member, tools/local/docker-compose.yaml), so these tests are skipped with another
 * database
 */
describe('Cache Functional', function () {
  // jane, the user of the tests: a request of itself
  const jane = { userID: 'cache-user-jane', username: 'jane.smith@testdomain.test' };
  const _ctx = { reqID: 'Test-Cache', lang: 'en', ...jane };
  let sessions = null; // the collection of the sessions
  let users = null; // the collection of the users

  /**
   * run a read: { r, isCached } its answer, and if the cache gave it, without a read of the database (a read caches its
   * object, when it can be cached)
   */
  const run = async (read) => {
    const spyRead = sinon.spy(DbOpsUtils, 'getOne');
    const r = await read();
    const isCached = !spyRead.callCount;
    spyRead.restore();
    return { r, isCached };
  };

  /**
   * check a session, as a read request does; read jane, as the validation of a request does
   */
  const checkSession = (secret) => {
    const tokenData = { purpose: 'session', username: jane.username, secret };
    return run(() => UsersAuthSessionsService.check(tokenData, _ctx));
  };
  const readUser = () => run(() => UsersService.getOne(jane.userID, { _id: 0 }, _ctx));

  /**
   * wait until a check is true (the changes of the database come a little later), at most 5 seconds
   */
  const waitUntil = async (check, name) => {
    for (let i = 0; i < 500; i++) {
      if (await check()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    chai.expect.fail(`Not in time: ${name}`);
  };

  /**
   * a new session of jane, used once, so it is in the cache
   * returns { id, secret }
   */
  const openSession = async () => {
    const res = await UsersAuthSessionsService.create('session', jane, _ctx);
    chai.expect(res.status).to.equal(201);
    await waitUntil(async () => (await checkSession(res.value.secret)).isCached, 'the new session');
    return res.value;
  };

  before(async function () {
    await TestsUtils.openCache(); // when only this file is run
    sessions = await UsersAuthSessionsDatabase.collection(_ctx);
    users = await UsersDatabase.collection(_ctx);
    const database = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    const hello = await database.command({ hello: 1 });
    if (!hello.setName) {
      console.log('\nThe database is not a replica set: the tests of the change stream are skipped');
      this.skip();
    }
  });

  beforeEach(async function () {
    const user = { id: jane.userID, email: jane.username, name: 'Jane Smith', status: 'active', schools: [] };
    await DbOpsUtils.post({ serviceName: 'users', collection: users }, user, _ctx);
    await waitUntil(async () => (await readUser()).isCached, 'the user');
  });

  afterEach(async function () {
    sinon.restore();
    await users?.deleteMany({ id: jane.userID });
    await sessions?.deleteMany({ userID: jane.userID });
  });

  after(async function () {});

  /**
   * the session and the user of a request are read again without the database, with the same answers
   */
  it('should read the session and the user without the database', async () => {
    const { id, secret } = await openSession();

    // check: the session
    const session = await checkSession(secret);
    chai.expect(session.isCached).to.equal(true);
    chai.expect(session.r.value).to.include({ id, purpose: 'session', ...jane });

    // check: the user, as in the database
    const user = await readUser();
    const inDatabase = await users.findOne({ id: jane.userID }, { projection: { _id: 0 } });
    chai.expect(user.isCached).to.equal(true);
    chai.expect(user.r.value).to.include({ id: jane.userID, name: 'Jane Smith', email: jane.username });
    chai.expect(user.r.value.modifiedCount).to.equal(inDatabase.modifiedCount);
  }).timeout(20000);

  /**
   * an ended session is refused by the next request, without waiting for the change stream: a logout, all the sessions of
   * the user (a new password), the oldest one over the limit
   */
  it('should refuse an ended session at once', async () => {
    // call: a logout, many times
    for (let i = 0; i < 20; i++) {
      const { id, secret } = await openSession();
      chai.expect((await UsersAuthSessionsService.end(id, _ctx)).status).to.equal(200);
      chai.expect((await checkSession(secret)).r.status).to.equal(401);
    }

    // call: all the sessions of the user
    const secrets = [(await openSession()).secret, (await openSession()).secret];
    chai.expect((await UsersAuthSessionsService.endAll(jane.userID, _ctx)).value).to.equal(2);
    for (const secret of secrets) {
      chai.expect((await checkSession(secret)).r.status).to.equal(401);
    }

    // call: one more than the limit
    const oldest = await openSession();
    for (let i = 0; i < UsersAuthConstants.SessionLimits.MaxPerUser; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2)); // each one with its own creation time
      await UsersAuthSessionsService.create('session', jane, _ctx);
    }
    chai.expect((await checkSession(oldest.secret)).r.status).to.equal(401);
  }).timeout(20000);

  /**
   * a secondary that does not have a change yet: an ended session is refused and a changed user is given as it is now
   * (the test database has one member, so the late secondary is a stub: it answers what it had before the change)
   */
  it('should not use the older object of a late secondary', async () => {
    const { id, secret } = await openSession();
    await readUser();
    const { getOne } = DbOpsUtils;
    const session = (await getOne({ collection: sessions }, id, {}, _ctx)).value;
    const user = (await getOne({ collection: users }, jane.userID, {}, _ctx)).value;
    const lateSecondary = async (config, objID, projection, usedCtx, options) => {
      const isPrimaryRead = options?.readPreference === DbOpsUtils.Constants.ReadPrimary;
      return isPrimaryRead
        ? await getOne(config, objID, projection, usedCtx, options)
        : { status: 200, value: { ...(objID === id ? session : user) } };
    };
    chai.expect(user.name).to.not.equal('Jane Late');

    // call: a changed user, then a logout
    await UsersService.patch(jane.userID, { set: { name: 'Jane Late' } }, _ctx);
    await UsersAuthSessionsService.end(id, _ctx);
    sinon.stub(DbOpsUtils, 'getOne').callsFake(lateSecondary);

    // check: just after the notification, and after the change stream brought the same changes
    const tokenData = { purpose: 'session', username: jane.username, secret };
    for (const time of [0, 500]) {
      await new Promise((resolve) => setTimeout(resolve, time));
      const resUser = await UsersService.getOne(jane.userID, { _id: 0 }, _ctx);
      chai.expect(resUser.value.name, `after ${time} ms`).to.equal('Jane Late');
      const resSession = await UsersAuthSessionsService.check(tokenData, _ctx);
      chai.expect(resSession.status, `after ${time} ms`).to.equal(401);
    }
  }).timeout(20000);

  /**
   * a change stream that is disconnected (its cursor is ended on the server): the application is told, so the cache is
   * emptied; the driver opens such a stream again by itself when it can, and would tell nobody
   */
  it('should know that the change stream is lost', async () => {
    // a database of its own, never dropped: the test database is dropped at the start of the tests, and a stream that is
    // opened less than a minute later (PastTime) meets that drop and is ended by it, not by this test
    const dbName = `${process.env.SMALL_API_DATABASE_DB}-stream`;
    const db = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, dbName, _ctx);
    const calls = [];
    const handlers = { onOpen: () => calls.push('open'), onChange: () => {}, onLost: () => calls.push('lost') };
    const spyOpen = sinon.spy(db, 'aggregate');
    const follower = DbChangeStreamUtils.follow(db, [], handlers, { maxTimeMS: 5000 });
    await waitUntil(() => calls.length === 1, 'the open stream');

    // call
    await db.command({ killCursors: '$cmd.aggregate', cursors: [spyOpen.firstCall.returnValue.id] });
    await waitUntil(() => calls.length === 3, 'the stream opened again');
    await follower.close();

    // check
    chai.expect(calls).to.deep.equal(['open', 'lost', 'open']);
  }).timeout(20000);

  /**
   * the last use of a session is saved: the next request has it, so it is not saved again
   */
  it('should save the last use of a session once', async () => {
    const { id, secret } = await openSession();
    const touch = UsersAuthConstants.SessionLimits.TouchInterval * 1000;
    const lastUsedAt = new Date(Date.now() - touch - 1000);
    await sessions.updateOne({ id }, { $set: { lastUsedAt }, $inc: { modifiedCount: 1 } });
    const spyPut = sinon.spy(DbOpsUtils, 'put');
    await waitUntil(async () => (await checkSession(secret)) && spyPut.callCount, 'the last use');

    // call
    await waitUntil(async () => (await checkSession(secret)).isCached, 'the used session');
    await checkSession(secret);

    // check
    chai.expect(spyPut.callCount).to.equal(1);
    chai.expect((await sessions.findOne({ id })).lastUsedAt.getTime()).to.be.above(lastUsedAt.getTime() + touch);
  }).timeout(20000);

  /**
   * a read just after a change of the user always gives the change: by the notification, or by the change stream
   */
  it('should read its own changes', async () => {
    for (let i = 1; i <= 30; i++) {
      const res = await UsersService.patch(jane.userID, { set: { name: `Jane ${i}` } }, _ctx);
      chai.expect(res.status).to.equal(200);
      chai.expect((await readUser()).r.value.name).to.equal(`Jane ${i}`);
    }
  }).timeout(20000);

  /**
   * the changes that this process does not make (another pod, a change of many objects, a change by hand): the change
   * stream tells them
   */
  it('should follow the changes made by others', async () => {
    const stubNotification = sinon.stub(CacheService, 'notification').resolves({ status: 200, value: false });
    const { id, secret } = await openSession();
    const other = await openSession();

    // call: the user is changed, with and without counting the change
    await users.updateOne({ id: jane.userID }, { $set: { name: 'Jane 1' }, $inc: { modifiedCount: 1 } });
    await waitUntil(async () => (await readUser()).r.value.name === 'Jane 1', 'a counted change');
    await waitUntil(async () => (await readUser()).isCached, 'the changed user');
    await users.updateOne({ id: jane.userID }, { $set: { name: 'Jane 2' } });
    await waitUntil(async () => (await readUser()).r.value.name === 'Jane 2', 'a change by hand');

    // call: the session is ended by another pod, the user is removed
    await sessions.deleteOne({ id });
    await waitUntil(async () => (await checkSession(secret)).r.status === 401, 'the ended session');
    chai.expect((await checkSession(other.secret)).isCached).to.equal(true);
    await users.deleteOne({ id: jane.userID });
    await waitUntil(async () => (await readUser()).r.status === 404, 'the removed user');

    // call: all the sessions are ended by hand, with their collection
    await sessions.drop();
    await waitUntil(async () => (await checkSession(other.secret)).r.status === 401, 'the dropped sessions');
    chai.expect(stubNotification.callCount).to.equal(0);
  }).timeout(20000);
});
