const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

describe('Jobs Service getOne', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a job with its inner jobs in it (their places in it: jobs.utils.test.js); the fields of the service are not returned
   */
  it('should getOne with success', async () => {
    // stub: an active job
    const job = { id: 'job1', titleID: 'resync', state: 'inprogress', lastModifiedTimestamp: new Date().toISOString() };
    const innerJob = { id: 'students1', titleID: 'students', state: 'inprogress', percentage: 18, parentQuota: 100 };
    const saved = { ...innerJob, jobID: 'job1', parentID: 'job1', position: 0, expiresAt: new Date() };
    sinon
      .stub(DbOpsUtils, 'getOne')
      .resolves({ status: 200, value: { ...job, percentage: 18, expiresAt: new Date() } });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [saved] });

    // call: no fields asked (the projection of a request without one)
    const res = await JobsService.getOne('job1', { _id: 0 }, _ctx);

    // check
    chai.expect(stubGetAll.firstCall.args[1].filter).to.deep.equal({ jobID: 'job1' });
    chai.expect(res).to.deep.equal({ status: 200, value: { ...job, percentage: 18, innerJobs: [innerJob] } });
  }).timeout(10000);

  /**
   * a page that follows a job asks only its percentage: the inner jobs are not read
   */
  it('should getOne read only the job when the inner jobs are not asked', async () => {
    // stub
    const now = new Date().toISOString();
    const job = { id: 'job1', type: 'job', state: 'inprogress', percentage: 18.004, lastModifiedTimestamp: now };
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: job });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });

    // call
    const res = await JobsService.getOne('job1', { _id: 0, state: 1, percentage: 1 }, _ctx);

    // check
    chai.expect(res.value).to.deep.equal({ state: 'inprogress', percentage: 18 });
    chai.expect(stubGetAll.callCount).to.equal(0);

    // case: the inner jobs are asked
    await JobsService.getOne('job1', { innerJobs: 1 }, _ctx);
    chai.expect(stubGetAll.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the id of an inner job: only this one is read, without the other ones of its job; an unknown id: 404
   */
  it('should getOne read an inner job', async () => {
    const notFound = { status: 404, error: { message: 'Not found' } };
    const innerJob = { id: 'students1', jobID: 'job1', state: 'inprogress', percentage: 33.333333, position: 0 };
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves(notFound);
    stubGetOne.onSecondCall().resolves({ status: 200, value: innerJob });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });

    // call
    const res = await JobsService.getOne('students1', { state: 1, percentage: 1 }, _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'students1', state: 'inprogress', percentage: 33.33 } });
    const names = stubGetOne.args.map(([config, id]) => [config.serviceName, id]);
    chai.expect(names[0]).to.deep.equal(['jobs', 'students1']);
    chai.expect(names[1][1]).to.equal('students1');
    chai.expect(stubGetOne.secondCall.args[2]).to.deep.equal({ _id: 0, state: 1, percentage: 1 });
    chai.expect(stubGetAll.callCount).to.equal(0);

    // an unknown one
    chai.expect(await JobsService.getOne('other', { state: 1 }, _ctx)).to.deep.equal(notFound);
  }).timeout(10000);

  /**
   * a job without activity for 10 minutes is cancelled, and read again on the primary; an ended one is never cancelled,
   * and one that has not started waits for its turn (a day)
   */
  it('should getOne cancel a job without activity', async () => {
    const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const recent = new Date(Date.now() - 9 * 60 * 1000).toISOString();
    const veryOld = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'job1' } });
    sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 1 });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    stubGetAll.onFirstCall().resolves({ status: 200, value: [] }); // no inner job has inner jobs
    stubGetAll.onSecondCall().resolves({ status: 200, value: [{ state: 'success' }, { state: 'cancelled' }] });

    // case: 11 minutes without activity
    const job = { id: 'job1', type: 'job', state: 'inprogress', percentage: 50, lastModifiedTimestamp: old };
    stubGetOne.onCall(0).resolves({ status: 200, value: job });
    stubGetOne.onCall(1).resolves({ status: 200, value: { ...job, state: 'cancelled' } });
    const res = await JobsService.getOne('job1', { state: 1 }, _ctx);

    // check: the change that claims it has the time in its filter, then the job ends
    const { filter } = stubPut.firstCall.args[5];
    chai.expect(filter.$or[0].lastModifiedTimestamp.$lt).to.be.a('string');
    chai.expect(stubPut.secondCall.args[2].state).to.equal('cancelled');
    chai.expect(stubGetOne.secondCall.args[4]).to.deep.equal({ readPreference: 'primary' });
    chai.expect(res.value).to.deep.equal({ state: 'cancelled' });

    // case: 9 minutes without activity, ended long ago, or not started for 11 minutes: nothing changes
    stubPut.resetHistory();
    stubGetOne.onCall(2).resolves({ status: 200, value: { ...job, lastModifiedTimestamp: recent } });
    stubGetOne.onCall(3).resolves({ status: 200, value: { ...job, state: 'success' } });
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('inprogress');
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('success');
    const notStarted = { ...job, state: 'notstarted' };
    stubGetOne.onCall(4).resolves({ status: 200, value: notStarted });
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('notstarted');
    chai.expect(stubPut.callCount).to.equal(0);

    // case: not started for more than a day
    stubGetOne.onCall(5).resolves({ status: 200, value: { ...notStarted, lastModifiedTimestamp: veryOld } });
    stubGetOne.onCall(6).resolves({ status: 200, value: { ...notStarted, state: 'cancelled' } });
    stubGetAll.onCall(2).resolves({ status: 200, value: [] });
    stubGetAll.onCall(3).resolves({ status: 200, value: [{ state: 'cancelled' }] });
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('cancelled');
  }).timeout(10000);

  /**
   * a request without a school, a job that is not found, a read or a cancel that fails
   */
  it('should answer the failures', async () => {
    const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
    const inactive = { status: 200, value: { id: 'job1', state: 'started', lastModifiedTimestamp: old } };
    const ended = { status: 200, value: { id: 'job1', state: 'success', lastModifiedTimestamp: old } };
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubPut = sinon.stub(DbOpsUtils, 'put');
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll');
    sinon.stub(DbOpsUtils, 'getAll').resolves(fail);

    // case: no school
    const resTenant = await JobsService.getOne('job1', null, { ..._ctx, tenantID: undefined });
    chai.expect(resTenant.error.message).to.equal('Missing tenant');

    // case: the job can not be read, its inner jobs can not be read
    stubGetOne.onCall(0).resolves(fail);
    chai.expect(await JobsService.getOne('job1', null, _ctx)).to.deep.equal(fail);
    stubGetOne.onCall(1).resolves(ended);
    chai.expect(await JobsService.getOne('job1', null, _ctx)).to.deep.equal(fail);

    // case: without activity, it can not be cancelled (the claim, then its inner jobs)
    stubGetOne.onCall(2).resolves(inactive);
    stubPut.onCall(0).resolves(fail);
    chai.expect(await JobsService.getOne('job1', null, _ctx)).to.deep.equal(fail);
    stubGetOne.onCall(3).resolves(inactive);
    stubPut.onCall(1).resolves({ status: 200, value: { id: 'job1' } });
    stubPutAll.resolves(fail);
    chai.expect(await JobsService.getOne('job1', null, _ctx)).to.deep.equal(fail);

    // case: its caller went on meanwhile (409), and the second read fails
    stubGetOne.onCall(4).resolves(inactive);
    stubGetOne.onCall(5).resolves(fail);
    stubPut.onCall(2).resolves({ status: 409, error: { message: 'Not changed' } });
    chai.expect(await JobsService.getOne('job1', null, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
