const _ = require('lodash');
const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const DbOpsUtils = require('../../utils/db-ops.utils.js');
const RestCommsUtils = require('../../utils/rest-communications.utils.js');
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
   * getAllByIDs local with success
   */
  it('should call getAllByIDs local with success', async () => {
    // local config
    let serviceName = 'Service';
    let localConfig = {
      local: {
        [serviceName]: {
          getAllByIDs: sinon.stub().callsFake((ids, projection) => {
            return {
              status: 200,
              value: [
                {
                  id: 'id1',
                },
              ],
            };
          }),
        },
      },
    };

    // call: with the options of the read
    await RestCommsUtils.init(localConfig);
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let res = await RestCommsUtils.getAllByIDs(serviceName, ['id1'], { id: 1 }, _ctx, options);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the options go to the local service
    chai.expect(localConfig.local[serviceName].getAllByIDs.callCount).to.equal(1);
    chai.expect(localConfig.local[serviceName].getAllByIDs.firstCall.args[3]).to.deep.equal(options);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: [
        {
          id: 'id1',
        },
      ],
    });
  }).timeout(10000);

  /**
   * getAllByIDs local fail
   */
  it('should call getAllByIDs local and fail', async () => {
    // local config
    let serviceName = 'Service';
    let localConfig = {
      local: {
        [serviceName]: {
          getAllByIDs: sinon.stub().callsFake((ids, projection) => {
            return { error: { message: 'Test error message', error: new Error('Test error').toString() } };
          }),
        },
      },
    };

    // call
    await RestCommsUtils.init(localConfig);
    let res = await RestCommsUtils.getAllByIDs(serviceName, ['id1'], { id: 1 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(localConfig.local[serviceName].getAllByIDs.callCount).to.equal(1);

    chai.expect(res).to.deep.equal({
      error: {
        error: 'Error: Test error',
        message: 'Test error message',
      },
    });
  }).timeout(10000);

  /**
   * getAllByIDs remote with success
   */
  it('should call getAllByIDs remote with success', async () => {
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
    mockAxios.onPost().reply(200, { data: [{ id: 'id1', name: 'name' }] });

    // call
    await RestCommsUtils.init(restConfig);

    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let res = await RestCommsUtils.getAllByIDs(serviceName, ['id1'], { id: 1, name: 1 }, _ctx, options);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the ids are in the body
    const [call] = mockAxios.history.post;
    chai.expect(call.url).to.include('/api/v1/service/get-by-ids');
    chai.expect(JSON.parse(call.data)).to.deep.equal({ ids: ['id1'], projection: { id: 1, name: 1 } });

    // the options of the read are in the service token (only a service sets them)
    chai.expect(JwtUtils.encrypt.firstCall.args[0].options).to.deep.equal(options);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: [
        {
          id: 'id1',
          name: 'name',
        },
      ],
    });
  }).timeout(10000);

  /**
   * getAllByIDs remote with failure
   */
  it('should call getAllByIDs remote with failure', async () => {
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
    mockAxios.onPost().reply(500, {});

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.getAllByIDs(serviceName, ['id1'], null, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai
      .expect(res.error.message)
      .to.include(`Calling POST ${configUrl}/api/v1/service/get-by-ids failed with status 500`);
  }).timeout(10000);

  /**
   * many ids: 5000 in a call; a busy service is asked again, as for the other reads
   */
  it('should call getAllByIDs remote with many ids', async () => {
    const rest = { Service: { protocol: 'http', host: 'localhost', port: 1234, path: '/api/internal_v1/service' } };
    await RestCommsUtils.init({ rest });
    mockAxios.onPost().replyOnce(502, {});
    mockAxios.onPost().reply((call) => [200, { data: JSON.parse(call.data).ids.map((id) => ({ id })) }]);

    // call
    const ids = Array.from({ length: 12000 }, (value, index) => `id${index}`);
    const res = await RestCommsUtils.getAllByIDs('Service', ids, { id: 1 }, _ctx);

    // check: the first call is sent again
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value.map(({ id }) => id)).to.deep.equal(ids);
    const counts = mockAxios.history.post.map((call) => JSON.parse(call.data).ids.length);
    chai.expect(counts).to.deep.equal([5000, 5000, 5000, 2000]);

    // no ids: no call
    mockAxios.resetHistory();
    chai.expect(await RestCommsUtils.getAllByIDs('Service', [], null, _ctx)).to.deep.equal({ status: 200, value: [] });
    chai.expect(mockAxios.history.post).to.have.length(0);
  }).timeout(10000);
});
