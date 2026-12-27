const dns = require('dns');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const AffinityUtils = require('../../utils/affinity.utils.js');
const RestCommsUtils = require('../../utils/rest-communications.utils.js');

/**
 * the calls to a service with several pods; the choice of the pod is in affinity.utils.getHosts.test.js
 */
describe('Rest Communications Utils Affinity', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service', userID: 'jane' };
  const serviceName = 'Service';
  const restConfig = {
    issuer: 'test-issuer',
    s2sPass: process.env.SMALL_API_S2SPASS,
    origin: 'https://api.testdomain.test',
    rest: { [serviceName]: { protocol: 'http', host: 'service-pods', port: 8182, path: '/api/v1/service' } },
  };

  let currentConfig = null;
  let mockAxios = null;

  /**
   * the addresses that were called: ['10.0.2.1', ...]
   */
  const getCalledHosts = () => mockAxios.history.get.map((request) => new URL(request.url).hostname);

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    currentConfig = await RestCommsUtils.getConfig();
    await RestCommsUtils.init({ ...restConfig });
    sinon.stub(RestCommsUtils.Constants.Retry, 'Delay').value(1);

    // stub: a service with three pods
    const addresses = ['10.0.2.1', '10.0.2.2', '10.0.2.3'].map((address) => ({ address, family: 4 }));
    sinon.stub(dns.promises, 'lookup').resolves(addresses);
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    await RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * the calls of a user go to the same pod, the ones of all the users to all the pods
   */
  it('should call the same pod for the same user', async () => {
    mockAxios.onGet().reply(200, { id: 'id1' });

    // call: the same user, then others
    for (let i = 0; i < 5; i++) {
      await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    }
    chai.expect(new Set(getCalledHosts()).size).to.equal(1);
    chai.expect(mockAxios.history.get[0].url).to.match(/^http:\/\/10\.0\.2\.[123]:8182\/api\/v1\/service\/id1$/);

    mockAxios.resetHistory();
    for (let i = 0; i < 50; i++) {
      await RestCommsUtils.getOne(serviceName, 'id1', null, { ..._ctx, userID: `user${i}` });
    }
    chai.expect(new Set(getCalledHosts()).size).to.equal(3);
  }).timeout(10000);

  /**
   * the check of a session (the user is not known yet): the same pod for the same token, and the token is not logged
   */
  it('should check a session on the same pod', async () => {
    mockAxios.onGet().reply(200, { userID: 'jane' });
    const spyLog = sinon.spy(console, 'log');
    const noUser = { ..._ctx, userID: undefined };
    const objInfo = { token: 'secret-token-1', method: 'get', route: '/api/v1/classes' };

    // call
    for (let i = 0; i < 5; i++) {
      await RestCommsUtils.validate(serviceName, objInfo, 'SmallApp-token', noUser);
    }

    // check
    const calls = Object.values(mockAxios.history).flat();
    chai.expect(calls).to.have.length(5);
    chai.expect(new Set(calls.map((request) => new URL(request.url).hostname)).size).to.equal(1);
    const logs = spyLog.args.flat().map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg)));
    chai.expect(logs.filter((log) => log.includes('secret-token-1'))).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a pod that is not reached: the next attempt goes to another one, and so do the next calls
   */
  it('should call another pod when one is not reached', async () => {
    // stub: the pod of jane stopped
    const [stopped] = await AffinityUtils.getHosts('service-pods', 'jane');
    mockAxios.onGet().reply((request) => {
      const failure = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
      return new URL(request.url).hostname === stopped ? Promise.reject(failure) : [200, { id: 'id1' }];
    });

    // call
    const res = await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'id1' } });
    await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);

    // check: the stopped one was called once
    const hosts = getCalledHosts();
    chai.expect(hosts).to.have.length(3);
    chai.expect(hosts[0]).to.equal(stopped);
    chai.expect(hosts[1]).to.not.equal(stopped);
    chai.expect(hosts[2]).to.equal(hosts[1]);
  }).timeout(10000);

  /**
   * a call that is not worth a wait: its own number of attempts and time limit
   */
  it('should use the attempts and the time limit of the call', async () => {
    const failure = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    mockAxios.onGet().reply(() => Promise.reject(failure));

    // call
    const config = { serviceName, method: 'GET', path: '/id1', attempts: 1, timeout: 1000 };
    const res = await RestCommsUtils.restCall(config, _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(mockAxios.history.get).to.have.length(1);
    chai.expect(mockAxios.history.get[0].timeout).to.equal(1000);
  }).timeout(10000);
});
