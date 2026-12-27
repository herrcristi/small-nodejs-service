const sinon = require('sinon');
const chai = require('chai');

const GatewayProxy = require('../../../gateway/gateway.proxy.js');

const ConfigServices = require('../../../services/config.services.js');
const Gateway = require('../../../gateway/gateway.js');

describe('Gateway', function () {
  let previousTrustProxy = null;

  before(async function () {});

  beforeEach(async function () {
    previousTrustProxy = process.env.SMALL_API_TRUST_PROXY;
  });

  afterEach(async function () {
    sinon.restore();
    if (previousTrustProxy === undefined) {
      delete process.env.SMALL_API_TRUST_PROXY;
    } else {
      process.env.SMALL_API_TRUST_PROXY = previousTrustProxy;
    }
  });

  after(async function () {});

  /**
   * init: the public path of each service goes to the port of its process, with the proxies in front of the api
   */
  it('should init the gateway with the path of each service', async () => {
    // stub
    const stubInit = sinon.stub(GatewayProxy, 'init').resolves({ app: {}, server: {} });
    process.env.SMALL_API_TRUST_PROXY = '1';
    const processes = ConfigServices.getProcesses('clusters');

    // call
    const res = await Gateway.init(8080, processes);

    // check
    chai.expect(res).to.deep.equal({ app: {}, server: {} });
    const [port, routes, settings] = stubInit.firstCall.args;
    chai.expect(port).to.equal(8080);
    chai.expect(settings).to.deep.equal({ trustProxy: '1', affinityCookie: 'SmallApp-token' });

    // every service with a public path (not the cache), the public path only, at the address of its process
    chai.expect(routes).to.have.length(11);
    chai.expect(routes[0]).to.deep.equal({ path: '/api/v1/schools', host: 'localhost', port: processes[0].port });
    chai.expect(routes.find((route) => route.path === '/api/v1/events').port).to.equal(processes[1].port);
    chai.expect(routes.find((route) => route.path === '/api/v1/locations').port).to.equal(processes[2].port);
    chai.expect(routes.find((route) => route.path === '/api/v1/schedules').port).to.equal(processes[3].port);
    chai.expect(routes.filter((route) => route.path.includes('internal'))).to.deep.equal([]);
  }).timeout(10000);
});
