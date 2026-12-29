const chai = require('chai');
const sinon = require('sinon');

const JobsUtils = require('../../utils/base-service.jobs.utils.js');

/**
 * the job of a long work: startJob, updateJob, finishJob
 */
describe('Base Service Jobs Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const jobCtx = { ..._ctx, tenantID: 'portal' };
  const jobInfo = { id: 'J1', tenantID: 'portal' };
  const fail = { status: 500, error: { message: 'Failed' } };
  const State = { Started: 'started', InProgress: 'inprogress', Success: 'success', Failed: 'failed' };
  let config = null;
  let job = null;

  before(async function () {});

  beforeEach(async function () {
    const service = { Constants: { State }, put: sinon.stub().resolves({ status: 200, value: {} }) };
    config = { service, messages: { success: 'text.success', failed: 'text.failed' } };
    job = { config, id: 'J1', _ctx: jobCtx };
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the job is started in its own tenant, that can be another one than the tenant of the work
   */
  it('should start the job', async () => {
    const res = await JobsUtils.startJob(config, jobInfo, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: job });
    chai.expect(config.service.put.args).to.deep.equal([['J1', { state: 'started' }, jobCtx]]);
  }).timeout(10000);

  /**
   * the job can not be started: it has ended, or the jobs service does not answer
   */
  it('should return the failure of the start', async () => {
    config.service.put.resolves(fail);
    chai.expect(await JobsUtils.startJob(config, jobInfo, _ctx)).to.deep.equal(fail);
    config.service.put.rejects(new Error('Stopped'));
    const res = await JobsUtils.startJob(config, jobInfo, _ctx);
    chai.expect([res.status, res.error.message]).to.deep.equal([500, 'Stopped']);
  }).timeout(10000);

  /**
   * a step of the work: with its percentage, 100 is only for the end; without it the job is only in progress
   */
  it('should update the job', async () => {
    for (const percentage of [0, 40, 100]) {
      chai.expect(await JobsUtils.updateJob(job, percentage)).to.deep.equal({ status: 200, value: true });
    }
    await JobsUtils.updateJob(job);
    chai.expect(config.service.put.args).to.deep.equal([
      ['J1', { percentage: 0 }, jobCtx],
      ['J1', { percentage: 40 }, jobCtx],
      ['J1', { percentage: 99 }, jobCtx],
      ['J1', { state: 'inprogress' }, jobCtx],
    ]);
  }).timeout(10000);

  /**
   * the job has ended, or it was removed: 410, the work stops; the jobs service does not answer: the work goes on
   */
  it('should tell when the job has ended', async () => {
    for (const status of [404, 409, 410]) {
      config.service.put.resolves({ ...fail, status });
      chai.expect(await JobsUtils.updateJob(job, 10), status).to.deep.equal({ ...fail, status: 410 });
    }
    config.service.put.resolves({ ...fail, status: 503 });
    chai.expect(await JobsUtils.updateJob(job, 10)).to.deep.equal({ status: 200, value: true });
    config.service.put.rejects(new Error('Stopped'));
    chai.expect(await JobsUtils.updateJob(job, 10)).to.deep.equal({ status: 200, value: true });
  }).timeout(10000);

  /**
   * the end of the work, with the count of the changed objects, or failed; nothing is thrown
   */
  it('should finish the job', async () => {
    await JobsUtils.finishJob(job, { status: 200, value: 7 });
    await JobsUtils.finishJob(job, fail);
    chai.expect(config.service.put.args).to.deep.equal([
      ['J1', { state: 'success', messageID: 'text.success', params: { count: 7 } }, jobCtx],
      ['J1', { state: 'failed', messageID: 'text.failed', params: {} }, jobCtx],
    ]);
    config.service.put.rejects(new Error('Stopped'));
    await JobsUtils.finishJob(job, fail);
  }).timeout(10000);
});
