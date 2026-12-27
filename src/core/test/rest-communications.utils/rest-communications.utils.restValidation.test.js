const _ = require('lodash');
const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const RestCommsUtils = require('../../utils/rest-communications.utils.js');
const JwtUtils = require('../../utils/jwt.utils.js');

describe('Rest Communications Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service', tenantID: 'tenantID' };
  let currentConfig = null;
  let mockAxios = null;
  let clock = null;

  // a request with a service token, as the web server gives it to the validation
  const getReq = (s2sToken, ctx) => ({ headers: { 'x-s2s-token': s2sToken }, _ctx: ctx });

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    clock = sinon.useFakeTimers();
    currentConfig = await RestCommsUtils.getConfig();
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * restValidation with success
   */
  it('should restValidation with success', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,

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
    let s2sToken;
    mockAxios.onPatch().reply((config) => {
      chai.expect(config.method).to.equal('patch');
      chai.expect(config.url).to.equal(`${configUrl}/api/v1/service/id1`);

      console.log(`\nRequest headers: ${JSON.stringify(config.headers, null, 2)}`);
      requestHeaders = config.headers;
      s2sToken = config.headers['x-s2s-token'];

      return [200, { id: 'id1', name: 'name', type: 'type' }];
    });

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.restCall(
      {
        serviceName,
        method: 'patch',
        path: '/id1',
        body: { set: { name: 'name' } },
      },
      {
        ..._ctx,
        reqMethod: 'patch',
        reqUrl: '/api/v1/service/id1',
        userID: 'userID',
        username: 'user@test.com',
        tenantName: 'School A',
        ipAddress: 'ip',
      }
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: { id: 'id1', name: 'name', type: 'type' },
    });

    // rest validation
    chai.expect(s2sToken).to.exist;

    // the receiving request: the same method and path
    const ctx = { ..._ctx, reqMethod: 'PATCH', reqPath: '/api/v1/service/id1' };
    const rv = RestCommsUtils.restValidation(getReq(s2sToken, ctx));
    console.log(`\ns2s validation returned: ${JSON.stringify(rv, null, 2)}`);
    chai.expect(rv).to.deep.equal({
      status: 200,
      value: {
        _ctx: {
          reqID: 'testReq',
          lang: 'en',
          service: 'Service',
          tenantID: 'tenantID',
          reqMethod: 'patch',
          reqUrl: '/api/v1/service/id1',
          userID: 'userID',
          username: 'user@test.com',
          tenantName: 'School A',
          ipAddress: 'ip',
        },
        method: 'PATCH',
        url: `${configUrl}/api/v1/service/id1`,
        timestamp: rv.value.timestamp,
        jti: rv.value.jti,
      },
    });
    chai.expect(rv.value.jti).to.be.a('string').and.not.empty;
    chai.expect(ctx).to.deep.equal({
      ..._ctx,
      reqMethod: 'PATCH',
      reqPath: '/api/v1/service/id1',
      callerMethod: 'patch',
      callerUrl: '/api/v1/service/id1',
      initialMethod: 'patch',
      initialUrl: '/api/v1/service/id1',
      ipAddress: 'ip',
      userID: 'userID',
      username: 'user@test.com',
      tenantName: 'School A',
    });
  }).timeout(10000);

  /**
   * the options of a read go in the service token: the called route gets them from its validation (only a service can
   * set them)
   */
  it('should restValidation give the options of the read of the calling service', async () => {
    // config
    const serviceName = 'Service';
    const restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,
      rest: {
        [serviceName]: {
          protocol: 'http',
          host: 'localhost',
          port: process.env.SMALL_API_PORT, // see test/test-setup.utils.js
          path: '/api/v1/service',
        },
      },
    };

    // stub: the token of the call
    let s2sToken;
    mockAxios.onGet().reply((config) => {
      s2sToken = config.headers['x-s2s-token'];
      return [200, { data: [], meta: { count: 0 } }];
    });

    // call: a read on the primary
    await RestCommsUtils.init(restConfig);
    const options = { readPreference: 'primary' };
    const callCtx = { ..._ctx, reqMethod: 'GET', reqUrl: '/api/v1/users-auth/login' };
    const res = await RestCommsUtils.restCall({ serviceName, method: 'GET', path: '', options }, callCtx);
    chai.expect(res.status).to.equal(200);

    // check: the called route gets the options
    const ctx = { ..._ctx, reqMethod: 'GET', reqPath: '/api/v1/service' };
    const rv = RestCommsUtils.restValidation(getReq(s2sToken, ctx));
    chai.expect(rv.status).to.equal(200);
    chai.expect(rv.value.options).to.deep.equal(options);
  }).timeout(10000);

  /**
   * a request of another service: a valid service token for this request (its method and path), not used yet by its
   * route (the rate limits do not count it)
   */
  it('should tell a request of another service by its valid service token', async () => {
    // config
    const serviceName = 'Service';
    const restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,
      rest: {
        [serviceName]: {
          protocol: 'http',
          host: 'localhost',
          port: process.env.SMALL_API_PORT, // see test/test-setup.utils.js
          path: '/api/v1/service',
        },
      },
    };

    // stub: the token of the call
    let s2sToken;
    mockAxios.onGet().reply((config) => {
      s2sToken = config.headers['x-s2s-token'];
      return [200, { data: [] }];
    });

    // call: a call of a service
    await RestCommsUtils.init(restConfig);
    const callCtx = { ..._ctx, reqMethod: 'GET', reqUrl: '/api/v1/users-auth/login' };
    await RestCommsUtils.restCall({ serviceName, method: 'GET', path: '' }, callCtx);

    // check: the request of the call
    const req = { headers: { 'x-s2s-token': s2sToken }, method: 'get', path: '/api/v1/service' };
    chai.expect(RestCommsUtils.isS2SRequest(req)).to.equal(true);

    // case: not for another path or method, without a token, with a value that is not a token
    chai.expect(RestCommsUtils.isS2SRequest({ ...req, path: '/api/v1/other' })).to.equal(false);
    chai.expect(RestCommsUtils.isS2SRequest({ ...req, method: undefined })).to.equal(false);
    chai.expect(RestCommsUtils.isS2SRequest({ method: 'GET', path: '/api/v1/service' })).to.equal(false);
    chai.expect(RestCommsUtils.isS2SRequest({ ...req, headers: { 'x-s2s-token': 'not-a-token' } })).to.equal(false);

    // case: used by its route (once): not anymore
    const rv = RestCommsUtils.restValidation(
      getReq(s2sToken, { ..._ctx, reqMethod: 'GET', reqPath: '/api/v1/service' })
    );
    chai.expect(rv.status).to.equal(200);
    chai.expect(RestCommsUtils.isS2SRequest(req)).to.equal(false);
  }).timeout(10000);

  /**
   * the checks of a request (https, the rate limits, the validation of its route) need its token: it is decrypted once,
   * and each check still compares it with the request
   */
  it('should decrypt the service token of a request once', async () => {
    // config
    const issuer = 'test-issuer';
    const s2sPass = process.env.SMALL_API_S2SPASS;
    await RestCommsUtils.init({ issuer, s2sPass, rest: {} });
    const data = {
      _ctx: { ..._ctx },
      method: 'GET',
      url: 'http://localhost:8080/api/v1/service',
      timestamp: new Date().toISOString(),
      jti: 'jti-once',
    };
    const s2sToken = JwtUtils.encrypt(data, issuer, _ctx, s2sPass).value;
    const spyDecrypt = sinon.spy(JwtUtils, 'decrypt');

    // call: the checks of one request
    const path = '/api/v1/service';
    const req = { ...getReq(s2sToken, { ..._ctx, reqMethod: 'GET', reqPath: path }), method: 'GET', path };
    chai.expect(RestCommsUtils.isS2SRequest(req)).to.equal(true);
    chai.expect(RestCommsUtils.isS2SRequest(req)).to.equal(true);
    chai.expect(RestCommsUtils.restValidation(req).status).to.equal(200);

    // check: decrypted once; used now, and refused the second time
    chai.expect(spyDecrypt.callCount).to.equal(1);
    chai.expect(RestCommsUtils.isS2SRequest(req)).to.equal(false);
    chai.expect(RestCommsUtils.restValidation(req).error.message).to.equal('Token was already used');

    // case: the same request later, or for another path: the decrypted token is compared again
    chai.expect(RestCommsUtils.isS2SRequest(Object.assign(req, { path: '/api/v1/other' }))).to.equal(false);
    clock.tick(61 * 1000);
    chai.expect(RestCommsUtils.restValidation(req).error.message).to.equal('Token is expired');
    chai.expect(spyDecrypt.callCount).to.equal(1);

    // case: another request with the same token is decrypted again (its own request), and refused
    const replayed = { ...req };
    chai.expect(RestCommsUtils.restValidation(replayed).status).to.equal(401);
    chai.expect(spyDecrypt.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * restValidation with failure
   */
  it('should restValidation with failure', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,

      rest: {},
    };

    // call init
    await RestCommsUtils.init(restConfig);

    // call
    const res = RestCommsUtils.restValidation(getReq('token', _ctx));
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res).to.deep.equal({
      status: 401,
      error: {
        message: 'Cannot decrypt data',
        error: new Error('Cannot decrypt data'),
      },
    });
  }).timeout(10000);

  /**
   * restValidation token expired
   */
  it('should restValidation token expired', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,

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
    let s2sToken;
    mockAxios.onPatch().reply((config) => {
      chai.expect(config.method).to.equal('patch');
      chai.expect(config.url).to.equal(`${configUrl}/api/v1/service/id1`);

      console.log(`\nRequest headers: ${JSON.stringify(config.headers, null, 2)}`);
      requestHeaders = config.headers;
      s2sToken = config.headers['x-s2s-token'];

      return [
        200,
        {
          id: 'id1',
          name: 'name',
          type: 'type',
        },
      ];
    });

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.restCall(
      {
        serviceName,
        method: 'patch',
        path: '/id1',
        body: { set: { name: 'name' } },
      },
      { ..._ctx }
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: { id: 'id1', name: 'name', type: 'type' },
    });

    chai.expect(s2sToken).to.exist;

    // time
    const time = new Date();
    clock.tick(60 * 1000 + 10); // 1 minute
    console.log(`\nElapsed time: ${new Date() - time}`);

    const ctx = { ..._ctx };
    const rv = RestCommsUtils.restValidation(getReq(s2sToken, ctx));
    console.log(`\ns2s validation returned: ${JSON.stringify(rv, null, 2)}`);

    chai.expect(rv).to.deep.equal({
      status: 401,
      error: {
        message: 'Token is expired',
        error: new Error('Token is expired'),
      },
    });
  }).timeout(10000);

  /**
   * a token is only for its request (method and path), for a short time, and only once
   */
  describe('token binding', function () {
    const issuer = 'test-issuer';
    const url = 'http://localhost:8080/api/internal_v1/users';
    const receiver = { ..._ctx, reqMethod: 'GET', reqPath: '/api/internal_v1/users' };

    // a token as the caller builds it (encrypted with the service password)
    const token = (data) =>
      JwtUtils.encrypt(
        {
          _ctx: { ..._ctx },
          method: 'GET',
          url,
          timestamp: new Date().toISOString(),
          jti: `jti-${Math.random()}`,
          ...data,
        },
        issuer,
        _ctx,
        process.env.SMALL_API_S2SPASS
      ).value;
    const validate = (s2sToken, ctx = receiver) => RestCommsUtils.restValidation(getReq(s2sToken, { ...ctx }));

    beforeEach(async function () {
      await RestCommsUtils.init({ issuer, s2sPass: process.env.SMALL_API_S2SPASS, rest: {} });
    });

    /**
     * a token is used once: a replay is refused
     */
    it('should accept a token once', () => {
      // a token for this request
      const s2sToken = token();

      // the first use is accepted, the second is refused
      chai.expect(validate(s2sToken).status).to.equal(200);
      chai.expect(validate(s2sToken).error.message).to.equal('Token was already used');
    });

    /**
     * a token without an id can not be checked for a replay, so it is refused
     */
    it('should refuse a token without an id', () => {
      chai.expect(validate(token({ jti: undefined })).error.message).to.equal('Token was already used');
    });

    /**
     * a token is bound to the method and the path of the request
     */
    it('should refuse a token for another method or path', () => {
      // another method, another path, a wrong url: refused
      chai.expect(validate(token({ method: 'POST' })).error.message).to.equal('Token is not for this request');
      chai.expect(validate(token({ url: `${url}/id1` })).error.message).to.equal('Token is not for this request');
      chai.expect(validate(token({ url: 'not a url' })).error.message).to.equal('Token is not for this request');

      // a GET with a query string: only the path is compared
      chai.expect(validate(token({ url: `${url}?email=a%40b.test&limit=1` })).status).to.equal(200);
    });

    /**
     * a token is valid only in a short time window
     */
    it('should refuse a token without a valid time, too old, or from the future', () => {
      // no time, a wrong time, older than a minute, more than 5 seconds in the future: refused
      const now = Date.now();
      for (const timestamp of [
        undefined,
        'not a date',
        new Date(now - 61 * 1000).toISOString(),
        new Date(now + 6 * 1000).toISOString(),
        new Date(now + 365 * 24 * 3600 * 1000).toISOString(),
      ]) {
        chai.expect(validate(token({ timestamp })).error.message).to.equal('Token is expired');
      }

      // a few seconds in the future is accepted (the clocks of two pods differ)
      chai.expect(validate(token({ timestamp: new Date(now + 4 * 1000).toISOString() })).status).to.equal(200);
    });

    /**
     * the used ids are remembered while their tokens are valid: the expired ones are forgotten, the others stay used
     */
    it('should still refuse the used tokens after the expired ones are forgotten', () => {
      // two tokens used one after the other: at 0 s and at 40 s
      chai.expect(validate(token()).status).to.equal(200);
      clock.tick(40 * 1000);
      const second = token();
      chai.expect(validate(second).status).to.equal(200);

      // at 70 s another one is used: the id of the first one is forgotten (65 s), the second one is still used
      clock.tick(30 * 1000);
      chai.expect(validate(token()).status).to.equal(200);
      chai.expect(validate(second).error.message).to.equal('Token was already used');
    });

    /**
     * a token that is expired is refused by its time, its id is not needed anymore
     */
    it('should forget the ids of the expired tokens', () => {
      // a first token is used
      const first = token();
      chai.expect(validate(first).status).to.equal(200);

      // later: the first id is removed when the next token is checked, and the first token is expired anyway
      clock.tick(2 * 60 * 1000);
      chai.expect(validate(token()).status).to.equal(200);
      chai.expect(validate(first).error.message).to.equal('Token is expired');
    });
  });
});
