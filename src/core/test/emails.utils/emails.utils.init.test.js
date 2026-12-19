const _ = require('lodash');
const mailer = require('nodemailer');
const crypto = require('crypto');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const CommonUtils = require('../../utils/common.utils.js');
const EmailsUtils = require('../../utils/emails.utils.js');

describe('Emails Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };
  const smtpConfig =
    '{ "host": "host", "port": "465", "user": "user", "password": "password", "from": "small@localhost" }';

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * init with fail
   */
  it('should init with fail', async () => {
    // stub
    let stubMailer = sinon.stub(mailer, 'createTransport').returns({
      verify: async () => {
        return false;
      },
    });

    let stubProcess = sinon.stub(process, 'exit');

    // call
    let res = await EmailsUtils.init(smtpConfig);

    chai.expect(stubMailer.callCount).to.equal(1);
    chai.expect(stubProcess.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * init with fail exception
   */
  it('should init with fail exception', async () => {
    // stub
    let stubMailer = sinon.stub(mailer, 'createTransport').returns({
      verify: async () => {
        throw 'Test error';
      },
    });

    let stubProcess = sinon.stub(process, 'exit');

    // call
    let res = await EmailsUtils.init(smtpConfig);

    chai.expect(stubMailer.callCount).to.equal(1);
    chai.expect(stubProcess.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * init with success
   */
  it('should init with success', async () => {
    // stub
    let stubMailer = sinon.stub(mailer, 'createTransport').returns({
      verify: async () => {
        return true;
      },
    });

    // call
    let res = await EmailsUtils.init(smtpConfig);

    chai.expect(stubMailer.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * TLS: from the start on the port 465, by STARTTLS (required) on another port; in debug mode STARTTLS only when the
   * server offers it
   */
  it('should init the transport with TLS', async () => {
    // stub: production
    const stubDebug = sinon.stub(CommonUtils, 'isDebug').returns(false);
    const stubMailer = sinon.stub(mailer, 'createTransport').returns({ verify: async () => true });

    // case: the port 465
    await EmailsUtils.init(smtpConfig);
    chai
      .expect(stubMailer.firstCall.args[0])
      .to.deep.include({ host: 'host', port: 465, secure: true, requireTLS: true });

    // case: the port 587 (STARTTLS, required)
    await EmailsUtils.init(smtpConfig.replace('465', '587'));
    chai.expect(stubMailer.secondCall.args[0]).to.deep.include({ port: 587, secure: false, requireTLS: true });

    // case: debug mode (a test server without TLS)
    stubDebug.returns(true);
    await EmailsUtils.init(smtpConfig.replace('465', '2525'));
    chai.expect(stubMailer.thirdCall.args[0]).to.deep.include({ port: 2525, secure: false, requireTLS: false });
    chai.expect(stubMailer.thirdCall.args[0]).to.not.have.property('tls'); // the certificate is checked (the default)
  }).timeout(10000);
});
