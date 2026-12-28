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
   * a job with its inner jobs in it, in their order; the fields of the database are not answered
   */
  it('should getOne with success', async () => {
    // stub: an active job, its inner jobs in any order
    const now = new Date().toISOString();
    const job = {
      id: 'job1',
      type: 'job',
      name: 'resync',
      state: 'inprogress',
      percentage: 18,
      lastModifiedTimestamp: now,
    };
    const inner = { type: 'inner-job', jobID: 'job1', state: 'inprogress', expiresAt: new Date(), jobQuota: 30 };
    const innerJobs = [
      { ...inner, id: 'members1', name: 'members', parentID: 'groups1', position: 1, quota: 50, percentage: 0 },
      { ...inner, id: 'names1', name: 'names', parentID: 'groups1', position: 0, quota: 50, percentage: 60 },
      { ...inner, id: 'groups1', name: 'groups', parentID: 'job1', position: 1, quota: 60, percentage: 30 },
      { ...inner, id: 'students1', name: 'students', parentID: 'job1', position: 0, quota: 40, percentage: 0 },
    ];
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: job });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: innerJobs });

    // call: no fields asked (the projection of a request without one)
    const res = await JobsService.getOne('job1', { _id: 0 }, _ctx);

    // check
    chai.expect(stubGetAll.firstCall.args[1].filter).to.deep.equal({ jobID: 'job1' });
    const fields = { type: 'inner-job', state: 'inprogress' };
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        ...job,
        innerJobs: [
          { ...fields, id: 'students1', name: 'students', quota: 40, percentage: 0 },
          {
            ...fields,
            id: 'groups1',
            name: 'groups',
            quota: 60,
            percentage: 30,
            innerJobs: [
              { ...fields, id: 'names1', name: 'names', quota: 50, percentage: 60 },
              { ...fields, id: 'members1', name: 'members', quota: 50, percentage: 0 },
            ],
          },
        ],
      },
    });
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
   * a job without activity for 5 minutes is cancelled, and read again on the primary; an ended one is never cancelled
   */
  it('should getOne cancel a job without activity', async () => {
    const old = new Date(Date.now() - 6 * 60 * 1000).toISOString();
    const recent = new Date(Date.now() - 4 * 60 * 1000).toISOString();
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'job1' } });
    sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 1 });
    sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });
    sinon.stub(DbOpsUtils, 'getAllValues').resolves({ status: 200, value: ['success', 'cancelled'] });

    // case: 6 minutes without activity
    const job = { id: 'job1', type: 'job', state: 'inprogress', percentage: 50, lastModifiedTimestamp: old };
    stubGetOne.onCall(0).resolves({ status: 200, value: job });
    stubGetOne.onCall(1).resolves({ status: 200, value: { ...job, state: 'cancelled' } });
    const res = await JobsService.getOne('job1', { state: 1 }, _ctx);

    // check: the write that claims it has the time in its filter, then the job ends
    const { filter } = stubPut.firstCall.args[5];
    chai.expect(filter.lastModifiedTimestamp.$lt).to.be.a('string');
    chai.expect(stubPut.secondCall.args[2]).to.deep.equal({ state: 'cancelled' });
    chai.expect(stubGetOne.secondCall.args[4]).to.deep.equal({ readPreference: 'primary' });
    chai.expect(res.value).to.deep.equal({ state: 'cancelled' });

    // case: 4 minutes without activity, or ended long ago: nothing changes
    stubPut.resetHistory();
    stubGetOne.onCall(2).resolves({ status: 200, value: { ...job, lastModifiedTimestamp: recent } });
    stubGetOne.onCall(3).resolves({ status: 200, value: { ...job, state: 'success' } });
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('inprogress');
    chai.expect((await JobsService.getOne('job1', { state: 1 }, _ctx)).value.state).to.equal('success');
    chai.expect(stubPut.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a request without a school, a job that is not found, a read or a cancel that fails
   */
  it('should answer the failures', async () => {
    const old = new Date(Date.now() - 6 * 60 * 1000).toISOString();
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
