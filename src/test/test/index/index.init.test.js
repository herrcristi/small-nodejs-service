const path = require('path');
const { once } = require('events');
const { spawn } = require('child_process');
const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TranslationsUtils = require('../../../core/utils/translations.utils.js');

const TestConstants = require('../../test-constants.js');
const Index = require('../../../index.js');
const ConfigServices = require('../../../services/config.services.js');
const WebServer = require('../../../web-server/web-server.js');
const WebServerConstants = require('../../../web-server/web-server.constants.js');

describe('Index', function () {
  const _ctx = { reqID: 'testReq', lang: 'en' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * init: the service started once (when index.js was loaded), init waits for the same start
   */
  it('should init the service once', async () => {
    // stub: a start again would init the services
    const stubConfig = sinon.stub(ConfigServices, 'init').resolves(true);

    // call twice
    const res = await Index.init();
    const resAgain = await Index.init();

    // check: started, not again
    chai.expect(res).to.equal(true);
    chai.expect(resAgain).to.equal(true);
    chai.expect(stubConfig.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * start success
   */
  it('should start with success', async () => {
    // stub
    let stubTranslations = sinon.stub(TranslationsUtils, 'initStrings').callsFake(() => {
      console.log(`\nTranslationsUtils.initStrings called`);
    });

    let stubConfig = sinon.stub(ConfigServices, 'init').callsFake(() => {
      console.log(`\nConfigServices.init called`);
    });

    let stubWebServer = sinon.stub(WebServer, 'init').callsFake(() => {
      console.log(`\nWebServer.init called`);
    });

    const stubSetup = sinon.stub(ConfigServices, 'setup').resolves();

    // call
    let res = await Index.start();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: all the services in this process (alllocal) on the port of the api, their setup right after, once
    chai.expect(res).to.equal(true);
    chai.expect(stubTranslations.callCount).to.equal(WebServerConstants.Languages.length);
    chai.expect(stubConfig.callCount).to.equal(1);
    chai.expect(stubConfig.firstCall.args).to.deep.equal(['alllocal', 'all']);
    chai.expect(stubWebServer.callCount).to.equal(1);
    chai.expect(stubWebServer.firstCall.args).to.deep.equal([TestConstants.Port]);
    chai.expect(stubSetup.args).to.deep.equal([[1]]);
  }).timeout(10000);

  /**
   * the mode and the process of a start, from its arguments
   */
  it('should get the mode and the process from the arguments', async () => {
    const node = ['node', 'index.js'];

    // run: npm start, a process of a mode of several (npm run clusters, a container)
    chai.expect(Index.getStartArgs(node, true)).to.deep.equal({ mode: 'alllocal', processName: undefined });
    chai.expect(Index.getStartArgs([...node, 'clusters', 'events'], true)).to.deep.equal({
      mode: 'clusters',
      processName: 'events',
    });

    // required (the tests): the arguments are the ones of the test runner, all the services are local
    chai.expect(Index.getStartArgs(['node', 'mocha', '--require', 'test/hooks.js'], false)).to.deep.equal({
      mode: 'alllocal',
    });
    chai.expect(Index.getStartArgs()).to.deep.equal({ mode: 'alllocal' });
  }).timeout(10000);

  /**
   * a process of several (npm run clusters, a container): its services on its port, the internal routes served, its
   * setup tried again while the other processes start
   */
  it('should start the services of a process of several', async () => {
    // stub
    sinon.stub(TranslationsUtils, 'initStrings').resolves();
    sinon.stub(TranslationsUtils, 'initEmails').resolves();
    const stubConfig = sinon.stub(ConfigServices, 'init').resolves();
    const stubWebServer = sinon.stub(WebServer, 'init').resolves({});
    const stubSetup = sinon.stub(ConfigServices, 'setup').resolves();
    const previousInternalRoutes = process.env.SMALL_API_INTERNAL_ROUTES;
    process.env.SMALL_API_INTERNAL_ROUTES = 'false';

    // call
    const res = await Index.start({ mode: 'clusters', processName: 'events' });
    const internalRoutes = process.env.SMALL_API_INTERNAL_ROUTES;
    process.env.SMALL_API_INTERNAL_ROUTES = previousInternalRoutes;

    // check: the services of the process on its port (the second one), the internal routes served
    chai.expect(res).to.equal(true);
    chai.expect(stubConfig.firstCall.args).to.deep.equal(['clusters', 'events']);
    const events = ConfigServices.getProcesses('clusters')[1];
    chai.expect(stubWebServer.firstCall.args).to.deep.equal([events.port]);
    chai.expect(internalRoutes).to.equal('true');

    // its setup, tried again while the others start
    chai.expect(stubSetup.args).to.deep.equal([[ConfigServices.Constants.SetupAttempts]]);
  }).timeout(10000);

  /**
   * a mode of several processes without the name of one: each process is started on its own, the start fails
   */
  it('should fail to start a mode of several processes without the name of one', async () => {
    // stub
    const stubProcess = sinon.stub(process, 'exit');
    const stubConfig = sinon.stub(ConfigServices, 'init').resolves();
    const stubWebServer = sinon.stub(WebServer, 'init').resolves({});

    // call
    const res = await Index.start({ mode: 'clusters' });

    // check: stopped, nothing started
    chai.expect(res).to.equal(undefined);
    chai.expect(stubProcess.args).to.deep.equal([[1]]);
    chai.expect(stubConfig.callCount).to.equal(0);
    chai.expect(stubWebServer.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * an unknown mode or process: the start fails
   */
  it('should fail to start an unknown mode or process', async () => {
    // stub
    const stubProcess = sinon.stub(process, 'exit');
    const stubConfig = sinon.stub(ConfigServices, 'init').resolves();
    sinon.stub(TranslationsUtils, 'initStrings').resolves();
    sinon.stub(TranslationsUtils, 'initEmails').resolves();

    // call
    const resMode = await Index.start({ mode: 'clusterz' });
    const resProcess = await Index.start({ mode: 'clusters', processName: 'unknown' });

    // check: stopped, no service started
    chai.expect(resMode).to.equal(undefined);
    chai.expect(resProcess).to.equal(undefined);
    chai.expect(stubProcess.callCount).to.equal(2);
    chai.expect(stubProcess.alwaysCalledWithExactly(1)).to.equal(true);
    chai.expect(stubConfig.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * start fail
   */
  it('should start fail', async () => {
    // stub
    let stubProcess = sinon.stub(process, 'exit').callsFake(() => {
      console.log(`\nProcess exit called`);
    });

    let stubTranslations = sinon.stub(TranslationsUtils, 'initStrings').callsFake(() => {
      console.log(`\nTranslationsUtils.initStrings throws exception`);
      throw new Error('Test');
    });

    // call
    let res = await Index.start();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(undefined);
    chai.expect(stubTranslations.callCount).to.equal(1);
    chai.expect(stubProcess.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * stop (SIGTERM, the stop of a container or a pod): the process ends without a failure
   */
  it('should end the process when it is stopped', async () => {
    const stubExit = sinon.stub(process, 'exit');

    Index.stop();

    chai.expect(stubExit.args).to.deep.equal([[0]]);
  }).timeout(10000);

  /**
   * run (node index.js): it is stopped by SIGTERM, and it checks its environment first (none here: it fails)
   */
  it('should check the environment when it is run', async () => {
    // call: node index.js, without settings
    const src = path.resolve(__dirname, '../../..');
    const child = spawn(process.execPath, ['index.js'], { cwd: src, env: { PATH: process.env.PATH } });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    const [code] = await once(child, 'exit');

    // check
    chai.expect(code).to.equal(1);
    chai.expect(output).to.include('Env var SMALL_API_URL is not set');
  }).timeout(10000);
});
