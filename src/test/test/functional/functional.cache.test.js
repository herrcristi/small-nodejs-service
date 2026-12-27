const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const CacheService = require('../../../services/cache/cache.service.js');
const ClassesConstants = require('../../../services/classes/classes.constants.js');
const ClassesDatabase = require('../../../services/classes/classes.database.js');
const ClassesService = require('../../../services/classes/classes.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');

/**
 * the cache with the change stream of the database: only a replica set has change streams (also one with a single member,
 * tools/local/docker-compose.yaml), so these tests are skipped with another database
 */
describe('Cache Functional', function () {
  const _ctx = { reqID: 'Test-Cache', lang: 'en', tenantID: TestConstants.Schools[0].id };
  let collection = null;

  /**
   * a call of the api: send('get', '/class1')
   */
  const send = (method, path, body) => {
    return supertest(TestConstants.WebServer)
      [method](`${ClassesConstants.ApiPath}${path}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send(body);
  };

  /**
   * read a class: { obj, isCached } the class (undefined: it does not exist), and if the cache gave it, without a read
   * of the database (a read caches it, when it can be cached)
   */
  const readClass = async (id) => {
    const spyRead = sinon.spy(DbOpsUtils, 'getAllByIDs');
    const r = await ClassesService.getAllByIDs([id], { _id: 0 }, _ctx);
    const isCached = !spyRead.callCount;
    spyRead.restore();
    return { obj: r.value[0], isCached };
  };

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
   * a class created by the api, then read, so it is in the cache
   */
  const createClass = async (name) => {
    const res = await send('post', '', { name, status: 'active', credits: 5, required: 'required' });
    chai.expect(res.status).to.equal(201);
    await waitUntil(async () => (await readClass(res.body.id)).isCached, 'the created class');
    return res.body.id;
  };

  before(async function () {
    await TestsUtils.openCache(); // when only this file is run
    collection = await ClassesDatabase.collection(_ctx);
    const database = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    const hello = await database.command({ hello: 1 });
    if (!hello.setName) {
      console.log('\nThe database is not a replica set: the tests of the change stream are skipped');
      this.skip();
    }
  });

  beforeEach(async function () {
    // the caller is an admin of the school
    const schools = [{ id: _ctx.tenantID, roles: ['admin'] }];
    const session = { userID: 'user.id', username: 'user.email', tenantVerified: true, schools };
    sinon.stub(UsersAuthRest, 'validate').resolves({ status: 200, value: session });
    await TestsUtils.initDatabase(_ctx);
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * a class that was read is read again without the database, with the same answer
   */
  it('should read an object without the database', async () => {
    const id = await createClass('Physics');
    const inDatabase = await collection.findOne({ id }, { projection: { _id: 0 } });
    chai.expect(await readClass(id)).to.deep.equal({ obj: inDatabase, isCached: true });

    // call
    const spyRead = sinon.spy(DbOpsUtils, 'getOne');
    const res = await send('get', `/${id}?projection=id,name,credits`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.include({ id, name: 'Physics', credits: 5 });
    chai.expect(res.body.required).to.equal(undefined);
    chai.expect(spyRead.callCount).to.equal(0);
  }).timeout(20000);

  /**
   * a read just after a change always gives the change: by the notification, or by the change stream
   */
  it('should read its own changes', async () => {
    const id = await createClass('Physics');

    // call: changed and read, many times
    for (let i = 1; i <= 30; i++) {
      const resPatch = await send('patch', `/${id}`, { set: { name: `Physics ${i}` } });
      chai.expect(resPatch.status).to.equal(200);
      const res = await send('get', `/${id}`);
      chai.expect(res.body.name).to.equal(`Physics ${i}`);
    }

    // call: deleted
    chai.expect((await send('delete', `/${id}`)).status).to.equal(200);
    chai.expect((await send('get', `/${id}`)).status).to.equal(404);
  }).timeout(20000);

  /**
   * some of the objects are cached, some are not: only the others are read in the database
   */
  it('should read in the database only the objects that are not cached', async () => {
    const cachedIDs = [await createClass('Physics'), await createClass('Chemistry')];
    const otherID = TestConstants.Classes[1].id;

    // call
    const spyFind = sinon.spy(DbOpsUtils, 'getAllByIDs');
    const ids = [cachedIDs[0], otherID, cachedIDs[1]];
    const res = await ClassesService.getAllByIDs(ids, { _id: 0, id: 1 }, _ctx);

    // check
    chai.expect(res.value.map((obj) => obj.id)).to.have.members(ids);
    chai.expect(spyFind.callCount).to.equal(1);
    chai.expect(spyFind.firstCall.args[1]).to.deep.equal([otherID]);

    // case: a list with a filter is always read in the database, entirely
    const spyAll = sinon.spy(DbOpsUtils, 'getAll');
    const resAll = await send('get', `?id=${ids.join(',')}&projection=id`);
    chai.expect(resAll.body.data.map((obj) => obj.id)).to.have.members(ids);
    chai.expect(spyAll.callCount).to.equal(1);
  }).timeout(20000);

  /**
   * a change that no notification tells (another pod, a change of many objects, a change by hand): the change stream
   * tells it, and the class is read again
   */
  it('should follow the changes without a notification', async () => {
    const id = await createClass('Physics');
    const stubNotification = sinon.stub(CacheService, 'notification').resolves({ status: 200, value: false });

    // call: changed in the database, with and without counting the change
    await collection.updateOne({ id }, { $set: { name: 'Physics 1' }, $inc: { modifiedCount: 1 } });
    await waitUntil(async () => (await readClass(id)).obj.name === 'Physics 1', 'a counted change');
    await waitUntil(async () => (await readClass(id)).isCached, 'the changed class');
    await collection.updateOne({ id }, { $set: { name: 'Physics 2' } });
    await waitUntil(async () => (await readClass(id)).obj.name === 'Physics 2', 'a change by hand');

    // call: removed
    await collection.deleteOne({ id });
    await waitUntil(async () => !(await readClass(id)).obj, 'the removed class');
    chai.expect((await ClassesService.getOne(id, {}, _ctx)).status).to.equal(404);
    chai.expect(stubNotification.callCount).to.equal(0);
  }).timeout(20000);

  /**
   * a deleted school: its collections are dropped, its objects are not given anymore
   */
  it('should forget the objects of a dropped collection', async () => {
    const id = await createClass('Physics');

    // call
    await collection.drop();

    // check
    await waitUntil(async () => !(await readClass(id)).obj, 'the dropped collection');
    chai.expect((await send('get', `/${id}`)).status).to.equal(404);
  }).timeout(20000);
});
