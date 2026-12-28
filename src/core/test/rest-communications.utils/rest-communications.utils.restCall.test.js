const _ = require('lodash');
const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const CommonUtils = require('../../utils/common.utils.js');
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
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * rest call remote with success
   */
  it('should rest call remote with success', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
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

    const configUrl = `http://localhost:${process.env.SMALL_API_PORT}`;

    // stub
    mockAxios.onPatch().reply((config) => {
      chai.expect(config.method).to.equal('patch');
      chai.expect(config.url).to.equal(`${configUrl}/api/v1/service/id1`);

      console.log(`\nRequest headers: ${JSON.stringify(config.headers, null, 2)}`);
      const s2sToken = config.headers['x-s2s-token'];
      chai.expect(s2sToken).to.exist;

      // the Origin of the call: the url of the api (allowed by the CORS check of the called service)
      chai.expect(config.headers.origin).to.equal(restConfig.origin);

      // the receiving request: the same method and path
      const receiver = { ..._ctx, reqMethod: 'PATCH', reqPath: '/api/v1/service/id1' };
      const rv = RestCommsUtils.restValidation({ headers: { 'x-s2s-token': s2sToken }, _ctx: receiver });
      console.log(`\ns2s validation returned: ${JSON.stringify(rv, null, 2)}`);
      chai.expect(rv).to.deep.equal({
        status: 200,
        value: {
          _ctx: {
            reqID: 'testReq',
            lang: 'en',
            service: 'Service',
          },
          method: 'PATCH',
          url: `${configUrl}/api/v1/service/id1`,
          timestamp: rv.value.timestamp,
          jti: rv.value.jti,
        },
      });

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
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: 'id1',
        name: 'name',
        type: 'type',
      },
    });
  }).timeout(10000);

  /**
   * rest call success with defaults
   */
  it('should rest call success with defaults', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,

      rest: {
        [serviceName]: {
          host: 'localhost',
          path: '/api/v1/service',
        },
      },
    };

    // stub
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
    mockAxios.onPatch().reply(200, {
      id: 'id1',
      name: 'name',
      type: 'type',
    });

    sinon.stub(CommonUtils, 'isDebug').returns(false);

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.restCall(
      {
        serviceName,
        method: 'patch',
        path: '/id1',
        body: { set: { name: 'name' } },
      },
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: 'id1',
        name: 'name',
        type: 'type',
      },
    });
  }).timeout(10000);

  /**
   * rest call fail service not found
   */
  it('should rest call fail service not found', async () => {
    // local config
    let serviceName = 'Service';
    let restConfig = {
      issuer: 'test-issuer',
      s2sPass: process.env.SMALL_API_S2SPASS,

      rest: {},
    };

    // stub
    mockAxios.onPatch().reply(200, {
      id: 'id1',
      name: 'name',
      type: 'type',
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
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.include('No service Service');
  }).timeout(10000);

  /**
   * rest call fail
   */
  it('should rest call fail', async () => {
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
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
    mockAxios.onPatch().reply(500, {});

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.restCall(
      {
        serviceName,
        method: 'patch',
        path: '/id1',
        body: { set: { name: 'name' } },
      },
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res.error.message).to.include(`Calling PATCH ${configUrl}/api/v1/service/id1 failed with status 500`);
  }).timeout(10000);

  /**
   * rest call conflict (409), an object that was ended (410) and refusal with a code: the reason and the code of the
   * service are kept, never the address of the service (the caller sends them to the user)
   */
  it('should rest call keep the reason of a conflict and the code of a refusal', async () => {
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

    // stub
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
    mockAxios.onPost().reply(409, { message: 'Request is in conflict', detail: 'The current password is not correct' });
    mockAxios.onPut().reply(410, { message: 'Request is for an object that was ended', detail: 'The job has ended' });
    mockAxios.onGet().reply(403, { message: 'Request is not having enough permissions', code: 'school-unavailable' });

    // call
    await RestCommsUtils.init(restConfig);
    const resConflict = await RestCommsUtils.restCall({ serviceName, method: 'post', path: '/check' }, _ctx);
    const resEnded = await RestCommsUtils.restCall({ serviceName, method: 'put', path: '/id1' }, _ctx);
    const resRefused = await RestCommsUtils.restCall({ serviceName, method: 'get', path: '/id1' }, _ctx);

    // check: the reason of the conflict and of the ended object; the code of the refusal (its message keeps the call, for the log only)
    chai.expect(resConflict.status).to.equal(409);
    chai.expect(resConflict.error.message).to.equal('The current password is not correct');
    chai.expect(resConflict.error).to.not.have.property('code');
    chai.expect([resEnded.status, resEnded.error.message]).to.deep.equal([410, 'The job has ended']);
    chai.expect(resRefused.status).to.equal(403);
    chai.expect(resRefused.error.code).to.equal('school-unavailable');
  }).timeout(10000);

  /**
   * rest call fail with exception
   */
  it('should rest call fail with exception', async () => {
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

    // stub
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
    mockAxios.onPatch().reply(500, {});

    // call
    await RestCommsUtils.init(restConfig);

    let res = await RestCommsUtils.restCall(
      {
        serviceName,
        method: 'patch',
        path: '/id1',
        body: { set: { name: 'name' } },
        validateStatus: false, // to throw exception
      },
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    chai.expect(res.error.message).to.include('Request failed with status code 500');
  }).timeout(10000);
});
