const sinon = require('sinon');
const chai = require('chai');

const TestConstants = require('../../test-constants.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const UsersAuthEmailsService = require('../../../services/users-auth/users-auth.emails.service.js');

describe('Users Auth Emails Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users', tenantID: 'school1' };
  const config = { serviceName: 'users-auth' };
  const username = 'jane.smith@testdomain.test';
  const args = { emailType: 'signup', resetType: 'signup', language: 'en', token: 'TOKEN_OF_JANE' };

  const sent = { status: 200, value: { messageID: 'message1' } };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const cancelled = { status: 410, error: { message: 'Test cancelled', error: new Error('Test cancelled') } };

  // the function of the provider that sends the email
  let stubSend;

  before(async function () {});

  beforeEach(async function () {
    stubSend = sinon.stub().resolves(sent);
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * stub the calls of the job: it is created with one inner job, and its updates succeed
   */
  const stubJob = () => {
    const job = { id: 'job1', innerJobs: [{ id: 'inner1' }] };
    const stubPost = sinon.stub(JobsRest, 'post').resolves({ status: 201, value: job });
    const stubPut = sinon.stub(JobsRest, 'put').resolves({ status: 200, value: {} });
    return { stubPost, stubPut };
  };

  /**
   * the updates of the job: [[id, change], ...]
   */
  const getUpdates = (stubPut) => stubPut.args.map(([objID, objInfo]) => [objID, objInfo]);

  /**
   * an email of a school: its job is created and started before the email, and succeeds after it
   */
  it('should send an email with its job', async () => {
    const { stubPost, stubPut } = stubJob();

    // call
    const res = await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx);

    // check: the email, sent once with the arguments of the provider
    chai.expect(res).to.deep.equal(sent);
    chai.expect(stubSend.args).to.deep.equal([[config, username, args, _ctx]]);

    // check: the job of the school names the email, never the token of its link
    chai.expect(stubPost.args).to.deep.equal([
      [
        {
          jobType: 'email',
          titleID: 'jobs.email.signup',
          params: { email: username },
          innerJobs: [{ titleID: 'jobs.email.send' }],
        },
        _ctx,
      ],
    ]);

    // check: started before the email, its end after it
    chai.expect(getUpdates(stubPut)).to.deep.equal([
      ['inner1', { state: 'started' }],
      ['inner1', { state: 'success', messageID: 'jobs.email.sent' }],
    ]);
    chai.expect(stubPut.firstCall.calledBefore(stubSend.firstCall)).to.equal(true);
    chai.expect(stubPut.secondCall.calledAfter(stubSend.firstCall)).to.equal(true);
  }).timeout(10000);

  /**
   * the job was cancelled before the email: it is not sent, the job is not updated again
   */
  it('should not send an email whose job was cancelled', async () => {
    const { stubPut } = stubJob();
    stubPut.resolves(cancelled);

    // call
    const res = await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx);

    // check
    chai.expect(res.status).to.equal(410);
    chai.expect(stubSend.callCount).to.equal(0);
    chai.expect(stubPut.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the mail server refuses the email, or the provider throws: the job fails, with its message on the job
   */
  it('should fail the job of an email that could not be sent', async () => {
    const { stubPut } = stubJob();
    const failed = ['job1', { state: 'failed', messageID: 'jobs.email.notsent' }];

    // case: refused
    stubSend.resolves(fail);
    chai.expect(await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx)).to.deep.equal(fail);
    chai.expect(getUpdates(stubPut)[1]).to.deep.equal(failed);

    // case: it throws (nobody waits for the email: nothing is thrown further)
    stubPut.resetHistory();
    stubSend.rejects(new Error('Test throw'));
    const res = await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx);
    chai.expect(res.status).to.equal(500);
    chai.expect(getUpdates(stubPut)[1]).to.deep.equal(failed);
  }).timeout(10000);

  /**
   * the jobs service fails (an answer with an error, or an error thrown by a direct call): the email is still sent, once
   */
  it('should send an email also when the jobs service fails', async () => {
    const { stubPost, stubPut } = stubJob();

    // case: the updates of the job fail
    for (const setFailure of [() => stubPut.resolves(fail), () => stubPut.rejects(new Error('Test throw'))]) {
      stubSend.resetHistory();
      setFailure();
      chai.expect(await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx)).to.deep.equal(sent);
      chai.expect(stubSend.callCount).to.equal(1);
    }

    // case: the job can not be created, so it is not updated
    for (const setFailure of [() => stubPost.resolves(fail), () => stubPost.rejects(new Error('Test throw'))]) {
      stubSend.resetHistory();
      stubPut.resetHistory();
      setFailure();
      chai.expect(await UsersAuthEmailsService.send(stubSend, config, username, args, _ctx)).to.deep.equal(sent);
      chai.expect(stubSend.callCount).to.equal(1);
      chai.expect(stubPut.callCount).to.equal(0);
    }
  }).timeout(10000);

  /**
   * no school (the reset of a password, a public form): the job is in the Portal School, created by the anonymous user;
   * the email is sent with the context of the request
   */
  it('should send an email without a school with a job of the portal school', async () => {
    const { stubPost, stubPut } = stubJob();
    const resetArgs = { ...args, emailType: 'reset-password', resetType: 'reset-password' };
    const publicCtx = { reqID: 'testReq', lang: 'en', service: 'Users' };
    const tenantID = TestConstants.PortalSchoolID;

    // call
    const res = await UsersAuthEmailsService.send(stubSend, config, username, resetArgs, publicCtx);

    // check: the email
    chai.expect(res).to.deep.equal(sent);
    chai.expect(stubSend.args).to.deep.equal([[config, username, resetArgs, publicCtx]]);

    // check: every call of the job is in the portal school
    const [job, jobCtx] = stubPost.firstCall.args;
    chai.expect(job.titleID).to.equal('jobs.email.reset-password');
    chai.expect(jobCtx).to.deep.equal({ ...publicCtx, tenantID, userID: 'anonymous', username: 'anonymous' });
    chai.expect(stubPut.args.map((callArgs) => callArgs[2])).to.deep.equal([jobCtx, jobCtx]);

    // case: a logged-in user without a school is the user of the job
    const userCtx = { ...publicCtx, userID: 'user1', username };
    await UsersAuthEmailsService.send(stubSend, config, username, resetArgs, userCtx);
    chai.expect(stubPost.secondCall.args[1]).to.deep.equal({ ...userCtx, tenantID });
  }).timeout(10000);

  /**
   * an email asked by a portal admin for a school (its first admin, or another one): the job is in the Portal School, with
   * the portal admin as its user; the email is sent with the context of the school (its name is in the email)
   */
  it('should send an email asked by a portal admin with a job of the portal school', async () => {
    const { stubPost } = stubJob();
    const user = { userID: 'portalAdmin1', username: 'portal.admin@testdomain.test' };

    // call
    const portalAdminCtx = { ..._ctx, ...user, roles: ['portal-admin'] };
    await UsersAuthEmailsService.send(stubSend, config, username, args, portalAdminCtx);

    // check
    chai
      .expect(stubPost.firstCall.args[1])
      .to.deep.equal({ ...portalAdminCtx, tenantID: TestConstants.PortalSchoolID });
    chai.expect(stubSend.firstCall.args[3]).to.deep.equal(portalAdminCtx);

    // case: an admin of the school: the job is in the school
    const adminCtx = { ..._ctx, ...user, roles: ['admin'] };
    await UsersAuthEmailsService.send(stubSend, config, username, args, adminCtx);
    chai.expect(stubPost.secondCall.args[1]).to.deep.equal(adminCtx);
  }).timeout(10000);
});
