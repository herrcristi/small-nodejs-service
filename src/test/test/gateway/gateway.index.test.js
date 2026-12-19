const path = require('path');
const { once } = require('events');
const { spawn } = require('child_process');
const sinon = require('sinon');
const chai = require('chai');

const TestConstants = require('../../test-constants.js');
const CommonUtils = require('../../../core/utils/common.utils.js');
const ConfigServices = require('../../../services/config.services.js');
const Gateway = require('../../../gateway/gateway.js');
const GatewayIndex = require('../../../gateway/index.js');

describe('Gateway Index', function () {
  let previousPort = null;

  before(async function () {});

  beforeEach(async function () {
    previousPort = process.env.SMALL_API_PORT;
  });

  afterEach(async function () {
    sinon.restore();
    process.env.SMALL_API_PORT = previousPort;
  });

  after(async function () {});

  /**
   * start: on the port of the api, in front of the processes of the mode
   */
  it('should start the gateway of a mode', async () => {
    // stub
    const stubInit = sinon.stub(Gateway, 'init').resolves({});
    const stubExit = sinon.stub(process, 'exit');

    // call
    const res = await GatewayIndex.start('clusters');

    // check
    chai.expect(res).to.equal(true);
    chai.expect(stubInit.callCount).to.equal(1);
    const [port, processes] = stubInit.firstCall.args;
    chai.expect(port).to.equal(TestConstants.Port);
    chai.expect(processes).to.deep.equal(ConfigServices.getProcesses('clusters'));
    chai.expect(stubExit.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a wrong configuration: an unknown mode, a mode of one process (no gateway), no port; it stops
   */
  it('should stop for a wrong configuration', async () => {
    // stub
    const stubInit = sinon.stub(Gateway, 'init').resolves({});
    const stubExit = sinon.stub(process, 'exit');

    // call: an unknown mode, a mode of one process
    chai.expect(await GatewayIndex.start('clusterz')).to.equal(undefined);
    chai.expect(await GatewayIndex.start('alllocal')).to.equal(undefined);

    // call: production without the proxies in front of it (the processes know https from the gateway)
    const previousDebug = process.env.SMALL_API_DEBUG;
    delete process.env.SMALL_API_DEBUG;
    chai.expect(await GatewayIndex.start('clusters')).to.equal(undefined);
    process.env.SMALL_API_DEBUG = previousDebug;
    CommonUtils.setDebug(true);

    // call: no port
    delete process.env.SMALL_API_PORT;
    chai.expect(await GatewayIndex.start('clusters')).to.equal(undefined);

    // check
    chai.expect(stubExit.args).to.deep.equal([[1], [1], [1], [1]]);
    chai.expect(stubInit.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * run (node gateway <mode>): it starts with the mode of its arguments (a mode of one process stops it)
   */
  it('should start with the mode of its arguments when it is run', async () => {
    // call: node gateway alllocal, in src
    const src = path.resolve(__dirname, '../../..');
    const env = { PATH: process.env.PATH, SMALL_API_PORT: '8096', SMALL_API_TRUST_PROXY: 'loopback' };
    const child = spawn(process.execPath, ['gateway', 'alllocal'], { cwd: src, env });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    const [code] = await once(child, 'exit');

    // check
    chai.expect(code).to.equal(1);
    chai.expect(output).to.include('No gateway for the mode alllocal');
  }).timeout(10000);

  /**
   * run: stopped by SIGTERM (the stop of a container or a pod), it ends without a failure
   */
  it('should stop on SIGTERM when it is run', async () => {
    // call: node gateway clusters, until it listens
    const src = path.resolve(__dirname, '../../..');
    const env = { PATH: process.env.PATH, SMALL_API_PORT: '8097', SMALL_API_TRUST_PROXY: 'loopback' }; // production
    const child = spawn(process.execPath, ['gateway', 'clusters'], { cwd: src, env });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    while (!output.includes('Gateway inited') && child.exitCode === null) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // call: the stop
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');

    // check
    chai.expect(code).to.equal(0);
    chai.expect(output).to.include('Gateway stopped');
  }).timeout(10000);

  /**
   * stop: the process ends without a failure
   */
  it('should end the process when it is stopped', async () => {
    const stubExit = sinon.stub(process, 'exit');

    GatewayIndex.stop();

    chai.expect(stubExit.args).to.deep.equal([[0]]);
  }).timeout(10000);
});
