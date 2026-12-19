const sinon = require('sinon');
const chai = require('chai');
const express = require('express');
const supertest = require('supertest');

const CommonUtils = require('../../utils/common.utils.js');
const HttpsMiddleware = require('../../web-server/https.middleware.js');
const RestCommsUtils = require('../../utils/rest-communications.utils.js');

describe('Https Middleware', function () {
  before(async function () {});

  beforeEach(async function () {
    // production (the middleware is used only there); the url of the api: the host of the redirects
    sinon.stub(CommonUtils, 'isDebug').returns(false);
    HttpsMiddleware.init('https://small.example.test');
  });

  afterEach(function () {
    sinon.restore();
    HttpsMiddleware.init(undefined);
  });

  after(async function () {});

  /**
   * an app behind a proxy it trusts (loopback: supertest), with the https middleware
   */
  const getApp = () => {
    const app = express();
    app.set('trust proxy', 'loopback');
    app.use(HttpsMiddleware.middleware);
    app.all('/api/v1/schools', (req, res) => res.status(200).json({ served: true }));
    return app;
  };

  /**
   * a read that came over http: redirected to the same path over https, at the host of the api (not the Host header)
   */
  it('should redirect a read over http to https, at the host of the api', async () => {
    // call: http, as the proxy tells it; a Host chosen by the client
    const res = await supertest(getApp())
      .get('/api/v1/schools?limit=20')
      .set('x-forwarded-proto', 'http')
      .set('Host', 'evil.test');

    // check: redirected for good, to the host of the api
    chai.expect(res.status).to.equal(301);
    chai.expect(res.headers.location).to.equal('https://small.example.test/api/v1/schools?limit=20');

    // case: no protocol from the proxy (the connection is http): redirected too
    const resNone = await supertest(getApp()).head('/api/v1/schools');
    chai.expect(resNone.status).to.equal(301);
  });

  /**
   * a change that came over http: refused (its body was already sent over http), never redirected
   */
  it('should refuse a change over http', async () => {
    // call
    const res = await supertest(getApp()).post('/api/v1/schools').set('x-forwarded-proto', 'http').send({ a: 1 });

    // check: refused with the reason
    chai.expect(res.status).to.equal(400);
    chai.expect(res.body).to.deep.equal({ message: 'Request is not valid', detail: 'Request must use HTTPS' });

    // case: no url of the api (no host to redirect to): a read is refused too
    HttpsMiddleware.init('not a url');
    const resRead = await supertest(getApp()).get('/api/v1/schools').set('x-forwarded-proto', 'http');
    chai.expect(resRead.status).to.equal(400);
  });

  /**
   * https from a proxy it trusts: served
   */
  it('should serve a request over https', async () => {
    // call
    const res = await supertest(getApp()).post('/api/v1/schools').set('x-forwarded-proto', 'https');

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({ served: true });
  });

  /**
   * https from a proxy it does not trust (or the client itself): not believed, the request is not served
   */
  it('should not believe the protocol of an address it does not trust', async () => {
    // an app that trusts no proxy
    const app = getApp();
    app.set('trust proxy', false);

    // call: the client says https
    const res = await supertest(app).get('/api/v1/schools').set('x-forwarded-proto', 'https');

    // check: redirected (it came over http)
    chai.expect(res.status).to.equal(301);
  });

  /**
   * a call of another service (a valid service token) over http: served (the services call each other inside their
   * network)
   */
  it('should serve a call of another service over http', async () => {
    // stub: a valid service token
    const stubS2S = sinon.stub(RestCommsUtils, 'isS2SRequest').returns(true);

    // call
    const res = await supertest(getApp()).post('/api/v1/schools').set('x-forwarded-proto', 'http');

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubS2S.callCount).to.equal(1);
  });
});
