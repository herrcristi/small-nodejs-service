const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const express = require('express');

const CommonUtils = require('../../../core/utils/common.utils.js');
const ConfigServices = require('../../../services/config.services.js');
const WebServer = require('../../../web-server/web-server.js');

describe('Web Server', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  let server = null;

  before(async function () {});

  beforeEach(async function () {
    server = null;
  });

  afterEach(async function () {
    sinon.restore();
    server?.close();
  });

  after(async function () {});

  /**
   * init success
   */
  it('should init success', async () => {
    const port = 8091;
    const path = '/test/webserver';

    const router = express.Router();
    router.route(path).get(async (req, res) => {
      console.log(`\nRoute path ${path} called\n`);
      res.status(200).json({ success: true });
      res.end();
    });

    // stub: the routes of the application (given at the init, before the answer of a route that does not exist), a
    // route open to all (no auth middleware)
    sinon.stub(ConfigServices, 'getRoutes').returns([router]);
    sinon.stub(ConfigServices, 'getUsersAuthMiddlewares').returns(null);

    // call
    let web = await WebServer.init(port);
    server = web?.server;

    // check
    chai.expect(web.app.mountpath).to.equal('/');

    let res = await supertest(`http://localhost:${port}`).get(`${path}`).set('Origin', `http://localhost:${port}`);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({ success: true });
  }).timeout(10000);

  /**
   * cors validation fails
   */
  it('should cors validation fails', async () => {
    const port = 8091;
    const path = '/test/webserver';

    // stub isDebug to false to trigger production mode and cors validation
    sinon.stub(CommonUtils, 'isDebug').returns(false);

    const router = express.Router();
    router.route(path).get(async (req, res) => {
      console.log(`\nRoute path ${path} called\n`);
      res.status(200).json({ success: true });
      res.end();
    });

    // stub: the routes of the application (given at the init, before the answer of a route that does not exist), a
    // route open to all (no auth middleware)
    sinon.stub(ConfigServices, 'getRoutes').returns([router]);
    sinon.stub(ConfigServices, 'getUsersAuthMiddlewares').returns(null);

    // call
    let web = await WebServer.init(port);
    server = web?.server;

    // check
    chai.expect(web.app.mountpath).to.equal('/');

    let res = await supertest(`http://localhost:${port}`).get(`${path}`).set('Origin', `blabla`);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check: refused; in production the cause is only logged
    chai.expect(res.status).to.equal(500);
    chai.expect(res.body).to.deep.equal({ message: 'An unknown error has occured' });
  }).timeout(10000);
});
