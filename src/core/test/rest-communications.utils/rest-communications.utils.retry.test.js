const http = require('http');
const { once } = require('events');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const RestCommsUtils = require('../../utils/rest-communications.utils.js');
const JwtUtils = require('../../utils/jwt.utils.js');

/**
 * the calls tried again: a call that did not reach the service (any call); a call that can be repeated (a read, a put,
 * a notification) whose connection closed before its answer or answered by a proxy that could not reach the service
 * (502, 504); a notification that failed (500); never a call answered 503 (an overloaded service: a new attempt adds
 * load)
 */
describe('Rest Communications Utils Retry', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const serviceName = 'Service';
  const configUrl = `http://localhost:${process.env.SMALL_API_PORT}`;
  const restConfig = {
    issuer: 'test-issuer',
    s2sPass: process.env.SMALL_API_S2SPASS,
    origin: 'https://api.testdomain.test',
    rest: {
      [serviceName]: {
        protocol: 'http',
        host: 'localhost',
        port: process.env.SMALL_API_PORT, // see test/test-setup.utils.js
        path: '/api/v1/service',
      },
    },
  };

  let currentConfig = null;
  let mockAxios = null;

  /**
   * a failure of the network: the service was not reached (ECONNREFUSED), or the connection closed before the answer
   * (ECONNRESET)
   */
  const networkFailure = (code) => () => Promise.reject(Object.assign(new Error(`${code} failure`), { code }));

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    currentConfig = await RestCommsUtils.getConfig();
    await RestCommsUtils.init({ ...restConfig });

    // short pauses for the tests
    sinon.stub(RestCommsUtils.Constants.Retry, 'Delay').value(1);
    sinon.stub(RestCommsUtils.Constants.Retry, 'MaxDelay').value(2);
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    await RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * a call that did not reach the service (a process that stops, starts again): sent again, also a post, each time
   * with a new service token (a token is used once)
   */
  it('should send again a call that did not reach the service', async () => {
    // stub: refused twice, then created
    const stubEncrypt = sinon.spy(JwtUtils, 'encrypt');
    mockAxios
      .onPost(`${configUrl}/api/v1/service`)
      .replyOnce(networkFailure('ECONNREFUSED'))
      .onPost(`${configUrl}/api/v1/service`)
      .replyOnce(networkFailure('ECONNREFUSED'))
      .onPost(`${configUrl}/api/v1/service`)
      .replyOnce(201, { id: 'id1' });

    // call
    const res = await RestCommsUtils.post(serviceName, { name: 'Physics' }, _ctx);

    // check: created at the third attempt, each one with its own token
    chai.expect(res).to.deep.equal({ status: 201, value: { id: 'id1' } });
    chai.expect(mockAxios.history.post).to.have.length(3);
    const jtis = stubEncrypt.args.map((args) => args[0].jti);
    chai.expect(new Set(jtis).size).to.equal(3);
    const tokens = mockAxios.history.post.map((request) => request.headers['x-s2s-token']);
    chai.expect(new Set(tokens).size).to.equal(3);
  }).timeout(10000);

  /**
   * a call that never reaches the service: sent the number of attempts, then its failure is returned
   */
  it('should stop after the attempts', async () => {
    // stub
    mockAxios.onGet().reply(networkFailure('ECONNREFUSED'));

    // call
    const res = await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);

    // check: the failure, without the reason used by the retries
    chai.expect(mockAxios.history.get).to.have.length(RestCommsUtils.Constants.Retry.Attempts);
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('ECONNREFUSED failure');
    chai.expect(Object.keys(res)).to.deep.equal(['status', 'error']);
  }).timeout(10000);

  /**
   * an overloaded service (503: no free database connection in time, a call over its time limit): never sent again,
   * a new attempt would add load where there is already too much
   */
  it('should not send again a call the service can not take now', async () => {
    // stub
    mockAxios.onGet().reply(503, { message: 'No free database connection in time' });
    mockAxios.onPost().reply(503);

    // call: a read, a notification
    const resGet = await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    const resNotification = await RestCommsUtils.notification(serviceName, { serviceName: 'classes' }, _ctx);

    // check: once each
    chai.expect(resGet.status).to.equal(503);
    chai.expect(resNotification.status).to.equal(503);
    chai.expect(mockAxios.history.get).to.have.length(1);
    chai.expect(mockAxios.history.post).to.have.length(1);
  }).timeout(10000);

  /**
   * a call that can be repeated (a read, a put) whose connection closed before its answer, or answered by a proxy that
   * could not reach the service (502, 504): sent again; a post, a patch or a delete is not (it may have been done)
   */
  it('should send again a call whose connection closed only when it can be repeated', async () => {
    // stub: a read through a proxy, a put whose connection closed; then they succeed
    mockAxios
      .onGet()
      .replyOnce(502)
      .onGet()
      .replyOnce(504)
      .onGet()
      .replyOnce(200, { id: 'id1' })
      .onPut()
      .replyOnce(networkFailure('ECONNRESET'))
      .onPut()
      .replyOnce(200, { id: 'id1', name: 'Physics' });

    // call
    const resGet = await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    const resPut = await RestCommsUtils.put(serviceName, 'id1', { name: 'Physics' }, _ctx);

    // check
    chai.expect(resGet).to.deep.equal({ status: 200, value: { id: 'id1' } });
    chai.expect(resPut).to.deep.equal({ status: 200, value: { id: 'id1', name: 'Physics' } });
    chai.expect(mockAxios.history.get).to.have.length(3);
    chai.expect(mockAxios.history.put).to.have.length(2);

    // the calls that may have been done: once
    mockAxios.reset();
    mockAxios.onPost().reply(networkFailure('ECONNRESET'));
    mockAxios.onPatch().reply(502);
    mockAxios.onDelete().reply(504);
    chai.expect((await RestCommsUtils.post(serviceName, { name: 'Physics' }, _ctx)).status).to.equal(500);
    chai.expect((await RestCommsUtils.patch(serviceName, 'id1', { set: { name: 'X' } }, _ctx)).status).to.equal(502);
    chai.expect((await RestCommsUtils.delete(serviceName, 'id1', _ctx)).status).to.equal(504);
    chai.expect(mockAxios.history.post).to.have.length(1);
    chai.expect(mockAxios.history.patch).to.have.length(1);
    chai.expect(mockAxios.history.delete).to.have.length(1);

    // a read that failed (500, a refused call): once
    mockAxios.onGet().reply(500);
    chai.expect((await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx)).status).to.equal(500);
    chai.expect(mockAxios.history.get).to.have.length(1);
  }).timeout(10000);

  /**
   * a call over its time limit, without an answer or with one that stopped half way: once, the service is overloaded
   * (over http: the code of the error is the one of axios)
   */
  it('should not send again a call over its time limit', async () => {
    mockAxios.restore();
    sinon.stub(RestCommsUtils.Constants, 'Timeout').value(200);
    const paths = [];
    const server = http.createServer((req, res) => {
      paths.push(req.url);
      if (req.url.endsWith('/half')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"id":');
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    const rest = { [serviceName]: { protocol: 'http', host: '127.0.0.1', port, path: '/api/v1/service' } };
    await RestCommsUtils.init({ ...(await RestCommsUtils.getConfig()), rest });

    // call
    for (const id of ['none', 'half']) {
      const res = await RestCommsUtils.getOne(serviceName, id, null, _ctx);
      chai.expect(res.status, id).to.equal(500);
      chai.expect(res.error.message, id).to.equal('timeout of 200ms exceeded');
    }
    server.closeAllConnections();
    server.close();

    // check
    chai.expect(paths).to.deep.equal(['/api/v1/service/none', '/api/v1/service/half']);
  }).timeout(10000);

  /**
   * a notification whose handler failed (500: a write of the subscriber failed, like a primary that stepped down):
   * delivered again, the handlers are idempotent
   */
  it('should deliver again a notification that failed', async () => {
    // stub: failed twice, then done
    mockAxios
      .onPost(`${configUrl}/api/v1/service/notifications`)
      .replyOnce(500)
      .onPost(`${configUrl}/api/v1/service/notifications`)
      .replyOnce(500)
      .onPost(`${configUrl}/api/v1/service/notifications`)
      .replyOnce(200, ['schedule1']);

    // call
    const notification = { serviceName: 'classes', modified: [{ id: 'class1', name: 'Physics' }] };
    const res = await RestCommsUtils.notification(serviceName, notification, _ctx);

    // check: delivered at the third attempt, the same notification each time
    chai.expect(res).to.deep.equal({ status: 200, value: ['schedule1'] });
    chai.expect(mockAxios.history.post).to.have.length(3);
    for (const request of mockAxios.history.post) {
      chai.expect(JSON.parse(request.data)).to.deep.equal(notification);
    }
  }).timeout(10000);

  /**
   * a service of this process: a notification whose handler failed is done again, as over REST; another call that
   * failed is not (it was reached)
   */
  it('should do again a notification of a service of this process that failed', async () => {
    // stub
    const service = {
      notification: sinon.stub(),
      getOne: sinon.stub().resolves({ status: 500, error: { message: 'Failed' } }),
    };
    service.notification.onFirstCall().resolves({ status: 500, error: { message: 'Failed to update' } });
    service.notification.onSecondCall().resolves({ status: 200, value: ['schedule1'] });
    await RestCommsUtils.init({ local: { [serviceName]: service } });

    // call
    const notification = { serviceName: 'classes', modified: [{ id: 'class1' }] };
    const res = await RestCommsUtils.notification(serviceName, notification, _ctx);
    const resGet = await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: ['schedule1'] });
    chai.expect(service.notification.callCount).to.equal(2);
    chai.expect(service.notification.secondCall.args).to.deep.equal([notification, _ctx]);
    chai.expect(resGet.status).to.equal(500);
    chai.expect(service.getOne.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the pause before each attempt doubles, up to the most, and a part of it is random (so the callers of a service
   * that stopped do not all come back at the same time)
   */
  it('should wait longer before each attempt', async () => {
    // stub: the pauses 100, 200, 300 (the most) when the random part is the largest, half when it is the smallest
    sinon.stub(RestCommsUtils.Constants.Retry, 'Delay').value(100);
    sinon.stub(RestCommsUtils.Constants.Retry, 'MaxDelay').value(300);
    const stubRandom = sinon.stub(Math, 'random').returns(0.999999);
    const stubTimeout = sinon.stub(global, 'setTimeout').callsFake((resolve) => resolve());
    mockAxios.onGet().reply(networkFailure('ECONNREFUSED'));

    // call: the largest pauses
    await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    chai.expect(stubTimeout.args.map((args) => args[1])).to.deep.equal([100, 200, 300]);

    // call: the smallest pauses
    stubTimeout.resetHistory();
    stubRandom.returns(0);
    await RestCommsUtils.getOne(serviceName, 'id1', null, _ctx);
    chai.expect(stubTimeout.args.map((args) => args[1])).to.deep.equal([50, 100, 150]);
  }).timeout(10000);
});
