const _ = require('lodash');
const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const DbOpsUtils = require('../../utils/db-ops.utils.js');
const RestCommsUtils = require('../../utils/rest-communications.utils.js');
const RestApiUtils = require('../../utils/rest-api.utils.js');
const JwtUtils = require('../../utils/jwt.utils.js');

describe('Rest Communications Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  let currentConfig = null;
  let mockAxios = null;

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    currentConfig = await RestCommsUtils.getConfig();
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * getAll local with success
   */
  it('should call getAll local with success', async () => {
    // local config
    let serviceName = 'Service';
    let localConfig = {
      local: {
        [serviceName]: {
          getAll: sinon.stub().callsFake((filter) => {
            return {
              status: 200,
              value: [{ id: 'id1' }],
            };
          }),
        },
      },
    };

    // call
    await RestCommsUtils.init(localConfig);
    let res = await RestCommsUtils.getAll(serviceName, { filter: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(localConfig.local[serviceName].getAll.callCount).to.equal(1);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: [
        {
          id: 'id1',
        },
      ],
    });

    // case: the options of the read go to the local service
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    await RestCommsUtils.getAll(serviceName, { filter: {} }, _ctx, options);
    chai.expect(localConfig.local[serviceName].getAll.secondCall.args[2]).to.deep.equal(options);
  }).timeout(10000);

  /**
   * getAll local fail
   */
  it('should call getAll local and fail', async () => {
    // local config
    let serviceName = 'Service';
    let localConfig = {
      local: {
        [serviceName]: {
          getAll: sinon.stub().callsFake((filter) => {
            return {
              value: [{ id: 'id1' }],
            };
          }),
        },
      },
    };

    sinon.stub(RestApiUtils, 'buildFilterFromReq').returns({
      status: 400,
      error: { message: 'Test error message', error: new Error('Test error').toString() },
    });

    // call
    await RestCommsUtils.init(localConfig);
    let res = await RestCommsUtils.getAll(serviceName, { filter: {} }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(localConfig.local[serviceName].getAll.callCount).to.equal(0);

    chai.expect(res).to.deep.equal({
      status: 400,
      error: {
        error: 'Error: Test error',
        message: 'Test error message',
      },
    });
  }).timeout(10000);

  /**
   * getAll remote with success
   */
  it('should call getAll remote with success', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      rest: {
        [serviceName]: {
          protocol: 'http',
          host: 'localhost',
          port: process.env.SMALL_API_PORT, // see test/test-setup.utils.js
          path: '/api/v1/service',
        },
      },
    };

    // stub
    mockAxios.onGet().reply(200, {
      data: [{ id: 'id1' }],
      meta: { count: 1, limit: 0, skip: 0 },
    });

    // call
    await RestCommsUtils.init(restConfig);

    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let res = await RestCommsUtils.getAll(serviceName, `?id=id1&sort=id&limit=10`, _ctx, options);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the options of the read are in the service token (only a service sets them)
    chai.expect(JwtUtils.encrypt.firstCall.args[0].options).to.deep.equal(options);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: [
        {
          id: 'id1',
        },
      ],
      meta: {
        count: 1,
        limit: 0,
        skip: 0,
      },
    });
  }).timeout(10000);

  /**
   * getAll remote with failure
   */
  it('should call getAll remote with failure', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      rest: {
        [serviceName]: {
          protocol: 'http',
          host: 'localhost',
          port: process.env.SMALL_API_PORT, // see test/test-setup.utils.js
          path: '/api/v1/service',
        },
      },
    };

    const configUrl = `http://localhost:${process.env.SMALL_API_PORT}`;

    // stub
    mockAxios.onGet().reply(500, {});

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.getAll(serviceName, `id=id1&sort=id&limit=10`, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai
      .expect(res.error.message)
      .to.include(`Calling GET ${configUrl}/api/v1/service?id=id1&limit=10&skip=0&sort=id failed with status 500`);
  }).timeout(10000);

  /**
   * a service of this process: all the objects, read in chunks (the chunk size: 2 here), in the order asked and then
   * by the id; a limit asked and a skip asked are kept
   */
  it('should call getAll local in chunks', async () => {
    // stub: 5 objects, a chunk at most 2
    sinon.stub(RestCommsUtils.Constants, 'ChunkSize').value(2);
    const objects = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
    const service = {
      getAll: sinon.stub().callsFake((filter) => ({
        status: 200,
        value: objects.slice(filter.skip, filter.skip + filter.limit),
      })),
    };
    await RestCommsUtils.init({ local: { Service: service } });

    // call: all
    let res = await RestCommsUtils.getAll('Service', 'status=active&sort=-name', _ctx);

    // check: 3 chunks, the last one not full; sorted by the name, then the id
    chai.expect(res).to.deep.equal({ status: 200, value: objects });
    const filters = service.getAll.args.map((args) => args[0]);
    chai.expect(filters.map((filter) => [filter.limit, filter.skip])).to.deep.equal([
      [2, 0],
      [2, 2],
      [2, 4],
    ]);
    chai.expect(filters[0].sort).to.deep.equal({ name: -1, id: 1 });
    chai.expect(JSON.stringify(filters[0].filter)).to.include('active');

    // call: a limit and a skip (3 from the second one)
    service.getAll.resetHistory();
    res = await RestCommsUtils.getAll('Service', '?limit=3&skip=1', _ctx);
    chai.expect(res.value).to.deep.equal(objects.slice(1, 4));
    chai.expect(service.getAll.args.map((args) => [args[0].limit, args[0].skip])).to.deep.equal([
      [2, 1],
      [1, 3],
    ]);
    chai.expect(service.getAll.firstCall.args[0].sort).to.deep.equal({ id: 1 });

    // call: all, a full last chunk (4 objects): one more chunk, empty
    service.getAll.resetHistory();
    objects.pop();
    res = await RestCommsUtils.getAll('Service', 'limit=-1&sort=-id', _ctx);
    chai.expect(res.value).to.have.length(4);
    chai.expect(service.getAll.callCount).to.equal(3);
    chai.expect(service.getAll.firstCall.args[0].sort).to.deep.equal({ id: -1 });
  }).timeout(10000);

  /**
   * over REST: the chunks with the other parameters as they were asked, the meta of the first chunk
   */
  it('should call getAll remote in chunks', async () => {
    // stub: 3 objects, a chunk at most 2
    sinon.stub(RestCommsUtils.Constants, 'ChunkSize').value(2);
    const serviceName = 'Service';
    const restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,
      rest: {
        [serviceName]: { protocol: 'http', host: 'localhost', port: 8090, path: '/api/v1/service' },
      },
    };
    await RestCommsUtils.init(restConfig);
    const objects = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    mockAxios.onGet().reply((config) => {
      const skip = Number(new URL(config.url).searchParams.get('skip'));
      return [200, { data: objects.slice(skip, skip + 2), meta: { count: 3, limit: 2, skip } }];
    });

    // call
    const filter = encodeURIComponent(JSON.stringify({ 'groups.id': { $in: ['A'] } }));
    const res = await RestCommsUtils.getAll(serviceName, `filter=${filter}&projection=id,name`, _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: objects, meta: { count: 3, limit: 2, skip: 0 } });
    chai
      .expect(mockAxios.history.get.map((request) => request.url))
      .to.deep.equal([
        `http://localhost:8090/api/v1/service?filter=${filter}&projection=id,name&limit=2&skip=0&sort=id`,
        `http://localhost:8090/api/v1/service?filter=${filter}&projection=id,name&limit=2&skip=2&sort=id`,
      ]);

    // case: a chunk fails: its failure
    mockAxios.reset();
    mockAxios
      .onGet()
      .replyOnce(200, { data: objects.slice(0, 2), meta: {} })
      .onGet()
      .replyOnce(404);
    const resFail = await RestCommsUtils.getAll(serviceName, '', _ctx);
    chai.expect(resFail.status).to.equal(404);
  }).timeout(10000);
});
