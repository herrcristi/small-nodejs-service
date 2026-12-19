const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const fs = require('fs');
const Index = require('../../../index.js');
const CommonUtils = require('../../../core/utils/common.utils.js');
const ConfigSettings = require('../../../services/config.settings.js');

describe('Index', function () {
  const _ctx = { reqID: 'testReq', lang: 'en' };

  // production behind a proxy (it ends the TLS): no debug mode, the proxies it trusts
  const production = { NODE_ENV: 'production', SMALL_API_DEBUG: undefined, SMALL_API_TRUST_PROXY: 'loopback' };

  // secrets that are accepted in production (test values)
  const strongSecrets = {
    SMALL_API_SALT: '6f1c9a3e7b2d4085e1a9c3b7d2f4e60a8c1b3d5e7f90214365879abcdef01234',
    SMALL_API_S2SPASS: '9d4b7e1a3c6f0825b9e2d7a4c1f6083e',
    SMALL_API_PREVAUTHPASS: '2a7c5e9f1b3d6084c2e8a5f1d7b3096e',
    SMALL_API_AUTHPASS: '5e8b2d6a0c4f9173e6b1a8d3f5c0927b',
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
    CommonUtils.setDebug(ConfigSettings.isDebug()); // the debug mode of the tests (initEnv sets it from the environment)
  });

  after(async function () {});

  /**
   * initEnv success
   */
  it('should initEnv with success', async () => {
    // call
    let res = await Index.initEnv();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(true);
  }).timeout(10000);

  /**
   * initEnv production success
   */
  it('should initEnv for production with success', async () => {
    // stub
    let stubEnv = (stub = sinon.stub(process, 'env').value({
      ...process.env,
      ...production,
      NODE_ENV: undefined, // should default to production
      ...strongSecrets,
    }));

    // call
    let res = await Index.initEnv();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(true);
  }).timeout(10000);

  /**
   * initEnv not found
   */
  it('should init not found', async () => {
    // stub
    let stubEnv = (stub = sinon.stub(process, 'env').value({
      ...process.env,
      SMALL_API_URL: undefined,
    }));

    let stubProcessExit = sinon.stub(process, 'exit').callsFake((code) => {
      console.log(`\nProcess exit called with code ${code}`);
    });

    // call
    let res = await Index.initEnv();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(false);
    chai.expect(stubProcessExit.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * initEnv portal school id must be a UUID
   */
  it('should initEnv fail for a portal school id that is not a UUID', async () => {
    // stub: a portal school id that is not a UUID, and the exit
    sinon.stub(process, 'env').value({
      ...process.env,
      SMALL_API_PORTAL_SCHOOL_ID: 'not-a-uuid',
    });
    const stubProcessExit = sinon.stub(process, 'exit').callsFake((code) => {
      console.log(`\nProcess exit called with code ${code}`);
    });

    // call
    const res = await Index.initEnv();

    // check: refused, the process exits
    chai.expect(res).to.equal(false);
    chai.expect(stubProcessExit.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the secrets: placeholders, weak values and a shared service password are refused in production
   */
  it('should initEnv refuse placeholder, weak or shared secrets in production', async () => {
    // stub: the exit and the environment
    const stubProcessExit = sinon.stub(process, 'exit');
    const env = sinon.stub(process, 'env');

    // each wrong secret, the others strong: refused
    for (const secrets of [
      { SMALL_API_AUTHPASS: '00001111222233334444555566667777' }, // the example value
      { SMALL_API_SALT: 'bccc'.repeat(16) }, // the example salt
      { SMALL_API_PREVAUTHPASS: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, // weak
      { SMALL_API_S2SPASS: strongSecrets.SMALL_API_AUTHPASS }, // the same key for sessions and internal calls
      { SMALL_API_S2SPASS: strongSecrets.SMALL_API_PREVAUTHPASS },
    ]) {
      env.value({ ...process.env, ...production, ...strongSecrets, ...secrets });
      const res = await Index.initEnv();
      chai.expect(res).to.equal(false);
    }

    // check: the process exits for each one
    chai.expect(stubProcessExit.callCount).to.equal(5);
  }).timeout(10000);

  /**
   * in debug mode the example secrets are accepted, with a warning
   */
  it('should initEnv accept the example secrets in debug mode only (a warning)', async () => {
    // stub: the exit, and the example secrets in debug mode
    const stubProcessExit = sinon.stub(process, 'exit');
    sinon.stub(process, 'env').value({
      ...process.env,
      SMALL_API_DEBUG: '1',
      ...strongSecrets,
      SMALL_API_S2SPASS: '00001111222233334444555566667777',
      SMALL_API_AUTHPASS: '00001111222233334444555566667777',
    });

    // call
    const res = await Index.initEnv();

    // check: accepted, no exit
    chai.expect(res).to.equal(true);
    chai.expect(stubProcessExit.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the operator named in the legal documents (SMALL_API_LEGAL_CONFIG): refused in production when it is missing or a
   * field is missing, accepted with a warning in debug mode
   */
  it('should initEnv refuse the legal documents without their operator in production', async () => {
    // stub: the exit and the environment
    const stubProcessExit = sinon.stub(process, 'exit');
    const env = sinon.stub(process, 'env');

    // case: production, no operator, or one without a country: refused
    for (const legal of [
      undefined,
      '{ "name": "Example SRL", "address": "Street 1", "email": "legal@example.test" }',
    ]) {
      env.value({ ...process.env, ...production, ...strongSecrets, SMALL_API_LEGAL_CONFIG: legal });
      chai.expect(await Index.initEnv()).to.equal(false);
    }
    chai.expect(stubProcessExit.callCount).to.equal(2);

    // case: debug mode: accepted (a warning)
    stubProcessExit.resetHistory();
    env.value({ ...process.env, SMALL_API_DEBUG: '1', ...strongSecrets, SMALL_API_LEGAL_CONFIG: undefined });
    chai.expect(await Index.initEnv()).to.equal(true);
    chai.expect(stubProcessExit.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the debug mode: only SMALL_API_DEBUG=1 (NODE_ENV does not turn it on)
   */
  it('should initEnv set the debug mode from SMALL_API_DEBUG only', async () => {
    // stub: the exit and the environment
    sinon.stub(process, 'exit');
    const env = sinon.stub(process, 'env');

    // case: SMALL_API_DEBUG=1: debug
    env.value({ ...process.env, ...strongSecrets, SMALL_API_DEBUG: '1' });
    chai.expect(await Index.initEnv()).to.equal(true);
    chai.expect(CommonUtils.isDebug()).to.equal(true);

    // case: NODE_ENV dev, another value, none: production
    for (const debug of [undefined, 'true', '0']) {
      env.value({ ...process.env, ...production, ...strongSecrets, NODE_ENV: 'dev', SMALL_API_DEBUG: debug });
      chai.expect(await Index.initEnv()).to.equal(true);
      chai.expect(CommonUtils.isDebug()).to.equal(false);
    }
  }).timeout(10000);

  /**
   * production needs the proxies in front of the api (one ends the TLS): none, or every address ('true'), is refused;
   * the debug mode does not need them
   */
  it('should initEnv refuse production without the proxies it trusts', async () => {
    // stub: the exit and the environment
    const stubProcessExit = sinon.stub(process, 'exit');
    const env = sinon.stub(process, 'env');

    // case: production without a proxy it trusts: refused
    for (const trustProxy of [undefined, '', 'true', 'false']) {
      env.value({ ...process.env, ...production, ...strongSecrets, SMALL_API_TRUST_PROXY: trustProxy });
      chai.expect(await Index.initEnv()).to.equal(false);
    }
    chai.expect(stubProcessExit.callCount).to.equal(4);

    // case: debug mode: no proxy needed
    stubProcessExit.resetHistory();
    env.value({ ...process.env, ...strongSecrets, SMALL_API_DEBUG: '1', SMALL_API_TRUST_PROXY: undefined });
    chai.expect(await Index.initEnv()).to.equal(true);
    chai.expect(stubProcessExit.callCount).to.equal(0);
  }).timeout(10000);
});
