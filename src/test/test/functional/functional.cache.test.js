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
   * what the cache has of a class (undefined: nothing)
   */
  const getFromCache = async (id) => {
    const r = await CacheService.getAllByIDs('classes', { ids: [id] }, _ctx);
    return r.value.objects[0];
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
   * a class created by the api, which is then in the cache
   */
  const createClass = async (name) => {
    const res = await send('post', '', { name, status: 'active', credits: 5, required: 'required' });
    chai.expect(res.status).to.equal(201);
    await waitUntil(async () => (await getFromCache(res.body.id))?.name === name, 'the created class');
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
    const isOpen = async () => (await CacheService.getAllByIDs('classes', { ids: [] }, _ctx)).value.isOpen;
    await waitUntil(isOpen, 'the change stream');
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * a created class comes from the change stream: it is read without the database, with the same answer
   */
  it('should read an object without the database', async () => {
    const id = await createClass('Physics');
    const inDatabase = await collection.findOne({ id }, { projection: { _id: 0 } });
    chai.expect(await getFromCache(id)).to.deep.equal(inDatabase);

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
   * a change that no notification tells (another process whose notification was lost, a change by hand): the change
   * stream brings it
   */
  it('should follow the changes without a notification', async () => {
    const id = await createClass('Physics');
    const stubNotification = sinon.stub(CacheService, 'notification').resolves({ status: 200, value: false });

    // call: changed in the database, with and without counting the change
    await collection.updateOne({ id }, { $set: { name: 'Physics 1' }, $inc: { modifiedCount: 1 } });
    await waitUntil(async () => (await getFromCache(id))?.name === 'Physics 1', 'a counted change');
    await collection.updateOne({ id }, { $set: { name: 'Physics 2' } });
    await waitUntil(async () => (await getFromCache(id))?.name === 'Physics 2', 'a change by hand');

    // call: removed
    await collection.deleteOne({ id });
    await waitUntil(async () => !(await getFromCache(id)), 'the removed class');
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
    await waitUntil(async () => !(await getFromCache(id)), 'the dropped collection');
    chai.expect((await send('get', `/${id}`)).status).to.equal(404);
  }).timeout(20000);
});
