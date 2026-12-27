const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const CacheRest = require('../../../services/rest/cache.rest.js');

describe('Cache Rest', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  const config = { serviceName: 'classes', collection: {}, maxTimeMS: 30000 };
  const math = { _id: 'database-math', id: 'math', name: 'Math', credits: 5, modifiedCount: 1 };
  const art = { _id: 'database-art', id: 'art', name: 'Art', credits: 2, modifiedCount: 1 };
  let clock = null;
  let stubCall = null; // the calls to the cache
  let cached = null; // the answer of the cache

  before(async function () {});

  beforeEach(async function () {
    clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 * 1000 });
    cached = { isOpen: true, objects: [] };
    stubCall = sinon.stub(RestCommsUtils, 'call').callsFake(async (callConfig) => {
      return { status: 200, value: callConfig.localCall.fn === 'getAllByIDs' ? cached : 1 };
    });
  });

  afterEach(async function () {
    // after the pause of a failed call, so the next test asks the cache again
    clock.restore();
    sinon.restore();
  });

  after(async function () {
    await CacheRest.notification({ serviceName: 'classes', added: [] }, _ctx);
  });

  /**
   * an object of the cache is not read in the database
   */
  it('should give an object of the cache', async () => {
    cached.objects = [{ id: 'math', name: 'Math' }];
    const stubRead = sinon.stub(DbOpsUtils, 'getOne');

    // call
    const res = await CacheRest.getOne(config, 'math', { _id: 0, id: 1, name: 1 }, _ctx);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.deep.equal({ id: 'math', name: 'Math' });
    chai.expect(stubRead.callCount).to.equal(0);
    const [callConfig] = stubCall.firstCall.args;
    chai.expect(stubCall.callCount).to.equal(1);
    chai.expect(callConfig.serviceName).to.equal('cache-internal');
    chai.expect(callConfig.path).to.equal('/classes/read');
    chai.expect(callConfig.body).to.deep.equal({ ids: ['math'], projection: { _id: 0, id: 1, name: 1 } });
    chai.expect([callConfig.attempts, callConfig.timeout]).to.deep.equal([1, 1000]); // the caller does not wait for it
  }).timeout(10000);

  /**
   * an object that the cache does not have: read with all its fields, cached, and given with the projection of the read
   */
  it('should read and cache an object that is not in the cache', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { ...math }, time: 2 });

    // call
    const res = await CacheRest.getOne(config, 'math', { _id: 0, name: 1 }, _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: { name: 'Math' }, time: 2 });
    chai.expect(stubRead.firstCall.args.slice(0, 3)).to.deep.equal([config, 'math', {}]);
    chai.expect(stubCall.secondCall.args[0].path).to.equal('/classes');
    chai.expect(stubCall.secondCall.args[0].body.objects).to.deep.equal([math]);

    // case: it does not exist: the answer of the database, nothing is cached
    stubCall.resetHistory();
    stubRead.resolves({ status: 404, error: { message: 'Not found math' } });
    chai.expect((await CacheRest.getOne(config, 'math', {}, _ctx)).status).to.equal(404);
    chai.expect(stubCall.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * several objects: the ones of the cache, and only the others from the database
   */
  it('should read only the objects that are not in the cache', async () => {
    cached.objects = [{ id: 'math', name: 'Math', credits: 5 }];
    const stubRead = sinon.stub(DbOpsUtils, 'getAllByIDs').resolves({ status: 200, value: [{ ...art }] });

    // call
    const res = await CacheRest.getAllByIDs(config, ['math', 'art', 'missing'], { _id: 0, name: 1 }, _ctx);

    // check
    chai.expect(res.value).to.deep.equal([{ name: 'Math' }, { name: 'Art' }]);
    chai.expect(stubRead.firstCall.args.slice(0, 3)).to.deep.equal([config, ['art', 'missing'], {}]);
    chai.expect(stubCall.lastCall.args[0].body.objects).to.deep.equal([art]);

    // case: all of them are in the cache: no read
    stubRead.resetHistory();
    await CacheRest.getAllByIDs(config, ['math'], { name: 1 }, _ctx);
    chai.expect(stubRead.callCount).to.equal(0);

    // case: the read fails
    stubRead.resolves({ status: 503, error: { message: 'No free database connection in time' } });
    chai.expect((await CacheRest.getAllByIDs(config, ['art'], {}, _ctx)).status).to.equal(503);
  }).timeout(10000);

  /**
   * a read that must see the writes just done never asks the cache
   */
  it('should read on the primary only in the database', async () => {
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const stubOne = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: math });
    const stubAll = sinon.stub(DbOpsUtils, 'getAllByIDs').resolves({ status: 200, value: [math] });

    // call
    await CacheRest.getOne(config, 'math', { id: 1 }, _ctx, primary);
    await CacheRest.getAllByIDs(config, ['math'], { id: 1 }, _ctx, primary);

    // check
    chai.expect(stubOne.firstCall.args).to.deep.equal([config, 'math', { id: 1 }, _ctx, primary]);
    chai.expect(stubAll.firstCall.args).to.deep.equal([config, ['math'], { id: 1 }, _ctx, primary]);
    chai.expect(stubCall.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a closed cache, or one that does not answer: the same read in the database; a cache that does not answer is not asked
   * again for a while
   */
  it('should read in the database without the cache', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { id: 'math' } });
    cached.isOpen = false;

    // case: closed
    await CacheRest.getOne(config, 'math', { id: 1 }, _ctx);
    chai.expect(stubRead.lastCall.args.slice(0, 3)).to.deep.equal([config, 'math', { id: 1 }]);
    chai.expect(stubCall.callCount).to.equal(1);

    // case: it does not answer, then it is not asked
    stubCall.resolves({ status: 500, error: { message: 'connect ECONNREFUSED' } });
    for (let i = 0; i < 3; i++) {
      const res = await CacheRest.getOne(config, 'math', { id: 1 }, _ctx);
      chai.expect(res.value).to.deep.equal({ id: 'math' });
    }
    const resNotification = await CacheRest.notification({ serviceName: 'classes', modified: [math] }, _ctx);
    chai.expect(resNotification).to.deep.equal({ status: 200, value: false }); // the change stream brings the change
    chai.expect(stubCall.callCount).to.equal(2);

    // check: asked again after the pause
    clock.tick(CacheRest.Constants.PauseAfterFailure);
    await CacheRest.getOne(config, 'math', { id: 1 }, _ctx);
    chai.expect(stubCall.callCount).to.equal(3);
    clock.tick(CacheRest.Constants.PauseAfterFailure);
  }).timeout(10000);
});
