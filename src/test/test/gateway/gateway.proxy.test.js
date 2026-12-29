const dns = require('dns');
const { once } = require('events');
const http = require('http');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');
const express = require('express');

const AffinityUtils = require('../../../core/utils/affinity.utils.js');

const GatewayProxy = require('../../../gateway/gateway.proxy.js');

describe('Gateway Proxy', function () {
  // the processes behind the gateway: each one answers with what it received
  let processes = [];
  let gateway = null;

  /**
   * a process: it answers { name, method, url, headers, body } (the body as it was sent), and sets a cookie
   */
  const startProcess = async (name, port = 0, address = undefined) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        // the process stops while answering
        if (req.url.includes('cut')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.write('{ "name": ');
          res.flushHeaders();
          setTimeout(() => req.socket.destroy(), 50);
          return;
        }
        res.setHeader('set-cookie', `process=${name}`);
        res.setHeader('content-type', 'application/json');
        res.statusCode = req.url.includes('missing') ? 404 : 200;
        res.end(JSON.stringify({ name, method: req.method, url: req.url, headers: req.headers, body }));
      });
    });
    server.listen(port, address);
    await once(server, 'listening');
    processes.push(server);
    return server.address().port;
  };

  /**
   * the gateway in front of two processes: classes and users-auth
   */
  const startGateway = async (settings) => {
    const classesPort = await startProcess('classes');
    const usersAuthPort = await startProcess('users-auth');
    const routes = [
      { path: '/api/v1/classes', host: 'localhost', port: classesPort },
      { path: '/api/v1/users-auth', host: 'localhost', port: usersAuthPort },
    ];
    gateway = await GatewayProxy.init(0, routes, settings);
    return supertest(`http://localhost:${gateway.server.address().port}`);
  };

  /**
   * the gateway in front of a process with two pods: 127.0.0.1 and 127.0.0.2, on the same port
   */
  const startGatewayWithPods = async (host) => {
    const port = await startProcess('127.0.0.1', 0, '127.0.0.1');
    await startProcess('127.0.0.2', port, '127.0.0.2');
    const addresses = ['127.0.0.1', '127.0.0.2'].map((address) => ({ address, family: 4 }));
    sinon.stub(dns.promises, 'lookup').resolves(addresses);

    const routes = [{ path: '/api/v1/classes', host, port }];
    gateway = await GatewayProxy.init(0, routes, { trustProxy: '1', affinityCookie: 'SmallApp-token' });
    return supertest(`http://localhost:${gateway.server.address().port}`);
  };

  before(async function () {});

  beforeEach(async function () {
    processes = [];
    gateway = null;
  });

  afterEach(async function () {
    sinon.restore();
    gateway?.server.close();
    processes.forEach((server) => server.close());
  });

  after(async function () {});

  /**
   * a request goes to the process of its path, as it was sent, and the answer comes back as it was sent
   */
  it('should send a request to the process of its path', async () => {
    const request = await startGateway();

    // call
    const res = await request
      .post('/api/v1/users-auth/login?lang=en')
      .set('Cookie', 'token=abc')
      .set('Origin', 'http://localhost:8081')
      .send({ id: 'jane@testdomain.test', password: 'secret' });

    // check: the process of users-auth, the method, the url, the headers and the body as they were sent
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.name).to.equal('users-auth');
    chai.expect(res.body.method).to.equal('POST');
    chai.expect(res.body.url).to.equal('/api/v1/users-auth/login?lang=en');
    chai.expect(res.body.headers.cookie).to.equal('token=abc');
    chai.expect(res.body.headers.origin).to.equal('http://localhost:8081');
    chai.expect(res.body.headers['content-type']).to.equal('application/json');
    chai.expect(JSON.parse(res.body.body)).to.deep.equal({ id: 'jane@testdomain.test', password: 'secret' });

    // the answer: its status and its headers (the cookie of the process)
    chai.expect(res.headers['set-cookie']).to.deep.equal(['process=users-auth']);

    // the other process, its status
    const resClasses = await request.get('/api/v1/classes/missing');
    chai.expect(resClasses.status).to.equal(404);
    chai.expect(resClasses.body.name).to.equal('classes');
    chai.expect(resClasses.body.url).to.equal('/api/v1/classes/missing');
  }).timeout(10000);

  /**
   * the path of a route is the path or its start, as a whole part, in any case (as the routes of express)
   */
  it('should find the route of a path', async () => {
    const request = await startGateway();

    // the path, a path inside it, in another case
    for (const path of ['/api/v1/classes', '/api/v1/classes/', '/api/v1/classes/class1', '/API/V1/Classes/class1']) {
      const res = await request.get(path);
      chai.expect(res.status, path).to.equal(200);
      chai.expect(res.body.name, path).to.equal('classes');
    }

    // not a route: another path that starts the same, the internal routes, any other path
    for (const path of ['/api/v1/classesx', '/api/internal_v1/classes/notifications', '/api/v1', '/']) {
      const res = await request.get(path);
      chai.expect(res.status, path).to.equal(404);
      chai.expect(res.body.name, path).to.equal(undefined);
    }
  }).timeout(10000);

  /**
   * the headers of the connection are not sent to the process
   */
  it('should not send the headers of the connection', async () => {
    const request = await startGateway();

    // call
    const res = await request
      .get('/api/v1/classes')
      .set('Proxy-Authorization', 'Basic abc')
      .set('Keep-Alive', 'timeout=5')
      .set('x-request-id', 'request1');

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.headers['proxy-authorization']).to.equal(undefined);
    chai.expect(res.body.headers['keep-alive']).to.equal(undefined);
    chai.expect(res.body.headers['x-request-id']).to.equal('request1');
  }).timeout(10000);

  /**
   * the address and the protocol of the client: the ones the gateway finds (with the proxies it trusts), the ones sent
   * by a client that is not a trusted proxy are replaced
   */
  it('should send the address of the client it finds', async () => {
    // case: no proxy is trusted, the address and the protocol sent by the client are replaced with its own
    let request = await startGateway();
    let res = await request
      .get('/api/v1/classes')
      .set('X-Forwarded-For', '203.0.113.7')
      .set('X-Forwarded-Proto', 'https');
    chai.expect(res.body.headers['x-forwarded-for']).to.match(/^(::1|::ffff:127\.0\.0\.1|127\.0\.0\.1)$/);
    chai.expect(res.body.headers['x-forwarded-proto']).to.equal('http');

    gateway.server.close();
    processes.forEach((server) => server.close());
    processes = [];

    // case: one proxy is trusted (the one in front of the gateway): the client it sent
    request = await startGateway({ trustProxy: '1' });
    res = await request
      .get('/api/v1/classes')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.7')
      .set('X-Forwarded-Proto', 'https');
    chai.expect(res.body.headers['x-forwarded-for']).to.equal('203.0.113.7');
    chai.expect(res.body.headers['x-forwarded-proto']).to.equal('https');
  }).timeout(10000);

  /**
   * a process that stops while answering: the answer is cut (the client sees it failed, the gateway keeps working)
   */
  it('should cut the answer when the process stops while answering', async () => {
    const request = await startGateway();

    // call
    let failure = null;
    await request
      .get('/api/v1/classes/cut')
      .then(() => {})
      .catch((e) => (failure = e));

    // check: failed, and the next request is answered
    chai.expect(failure).to.not.equal(null);
    const res = await request.get('/api/v1/classes');
    chai.expect(res.status).to.equal(200);
  }).timeout(10000);

  /**
   * a process that does not answer: 502
   */
  it('should answer 502 when the process does not answer', async () => {
    const request = await startGateway();
    processes[0].close();
    await once(processes[0], 'close');

    // call
    const res = await request.get('/api/v1/classes');

    // check
    chai.expect(res.status).to.equal(502);
  }).timeout(10000);

  /**
   * a request that can not be sent: 500 without the details of the error, and the next requests are still sent
   */
  it('should answer 500 when a request can not be sent', async () => {
    const request = await startGateway();
    sinon.stub(AffinityUtils, 'getHosts').onFirstCall().rejects(new Error('secret cause')).resolves(['localhost']);

    // call: it fails
    const res = await request.get('/api/v1/classes');
    chai.expect(res.status).to.equal(500);
    chai.expect(res.text).to.equal('Internal Server Error');

    // call: the next one
    const nextRes = await request.get('/api/v1/classes');
    chai.expect(nextRes.status).to.equal(200);
    chai.expect(nextRes.body.name).to.equal('classes');
  }).timeout(10000);

  /**
   * a process with several pods: the requests of a session go to the same pod; before the login, the ones of an address
   */
  it('should send the requests of a session to the same pod', async () => {
    const request = await startGatewayWithPods('classes-pods1');
    const getPod = async (headers) => (await request.get('/api/v1/classes').set(headers)).body.name;

    // call: the same session from several addresses and with other cookies, then many sessions
    const pods = new Set();
    for (let i = 0; i < 5; i++) {
      const cookie = `theme=dark${i}; SmallApp-token=session1`;
      pods.add(await getPod({ Cookie: cookie, 'X-Forwarded-For': `203.0.113.${i}` }));
    }
    chai.expect(pods.size).to.equal(1);
    for (let i = 0; i < 30; i++) {
      pods.add(await getPod({ Cookie: `SmallApp-token=session${i}` }));
    }
    chai.expect([...pods].sort()).to.deep.equal(['127.0.0.1', '127.0.0.2']);

    // call: without a session: the same address, then many
    pods.clear();
    for (let i = 0; i < 5; i++) {
      pods.add(await getPod({ 'X-Forwarded-For': '203.0.113.7' }));
    }
    chai.expect(pods.size).to.equal(1);
    for (let i = 0; i < 30; i++) {
      pods.add(await getPod({ 'X-Forwarded-For': `203.0.113.${i}` }));
    }
    chai.expect(pods.size).to.equal(2);
  }).timeout(10000);

  /**
   * a pod that stopped: its requests go to the other one, with their body
   */
  it('should send a request to the next pod when its pod does not answer', async () => {
    const request = await startGatewayWithPods('classes-pods2');
    const [stopped, other] = await AffinityUtils.getHosts('classes-pods2', 'session1');
    const server = processes.find((item) => item.address().address === stopped);
    server.close();
    await once(server, 'close');

    // call
    const send = () => request.post('/api/v1/classes').set('Cookie', 'SmallApp-token=session1').send({ name: 'Math' });
    const res = await send();

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.name).to.equal(other);
    chai.expect(JSON.parse(res.body.body)).to.deep.equal({ name: 'Math' });

    // case: the other one stopped too: 502
    const otherServer = processes.find((item) => item.address()?.address === other);
    otherServer.closeAllConnections();
    otherServer.close();
    await once(otherServer, 'close');
    chai.expect((await send()).status).to.equal(502);
  }).timeout(10000);
});
