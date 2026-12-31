const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

describe('Jobs Service getAll', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const none = { status: 200, value: [] };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the list of the jobs: the newest first, their percentages with two decimals, no field of the database
   */
  it('should getAllForReq with success', async () => {
    // stub: no job without activity (the first read), then the list
    const jobs = [
      { id: 'job2', jobType: 'resync', state: 'inprogress', percentage: 33.333333333333336, expiresAt: new Date() },
      { id: 'job1', jobType: 'resync', state: 'success', percentage: 100, expiresAt: new Date() },
    ];
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    stubGetAll.onFirstCall().resolves(none);
    stubGetAll.onSecondCall().resolves({ status: 200, value: jobs });
    sinon.stub(DbOpsUtils, 'getAllCount').resolves({ status: 200, value: 2 });

    // call
    const res = await JobsService.getAllForReq({ query: { jobType: 'resync' } }, _ctx);

    // check: the filter of the inactive jobs: not ended, their last activity is older than 10 minutes, or than a day
    // when they have not started
    const [started, notStarted] = stubGetAll.firstCall.args[1].filter.$or;
    chai.expect([started.state, notStarted.state]).to.deep.equal([{ $in: ['started', 'inprogress'] }, 'notstarted']);
    for (const [{ lastModifiedTimestamp }, minutes] of [
      [started, 10],
      [notStarted, 24 * 60],
    ]) {
      const inactiveFor = Date.now() - new Date(lastModifiedTimestamp.$lt).getTime();
      chai.expect(inactiveFor).to.be.within(minutes * 60 * 1000 - 30000, minutes * 60 * 1000 + 30000);
    }

    // check: the list, without the internal jobs (a work between two services), also in its count
    chai.expect(stubGetAll.secondCall.args[1].sort).to.deep.equal({ createdTimestamp: -1 });
    for (const [, listFilter] of [stubGetAll.secondCall.args, DbOpsUtils.getAllCount.firstCall.args]) {
      const [reqFilter, notInternal] = listFilter.filter.$and;
      chai.expect(JSON.stringify(reqFilter)).to.include('resync');
      chai.expect(notInternal).to.deep.equal({ isInternal: { $ne: true } });
    }
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value.data).to.deep.equal([
      { id: 'job2', jobType: 'resync', state: 'inprogress', percentage: 33.33 },
      { id: 'job1', jobType: 'resync', state: 'success', percentage: 100 },
    ]);
    chai.expect(res.value.meta.count).to.equal(2);
  }).timeout(10000);

  /**
   * a job without activity is cancelled before the list, which is then read on the primary (the secondaries may not
   * have the change yet)
   */
  it('should cancel the jobs without activity before the list', async () => {
    // stub: job1 without activity (the claim is set), its inner jobs end, then the list
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    stubGetAll.onCall(0).resolves({ status: 200, value: [{ id: 'job1' }] });
    stubGetAll.onCall(1).resolves(none); // its inner jobs with inner jobs
    stubGetAll.onCall(2).resolves({ status: 200, value: [{ state: 'cancelled' }] }); // the states of its inner jobs
    stubGetAll.onCall(3).resolves({ status: 200, value: [{ id: 'job1' }] }); // the list, only the ids asked
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'job1' } });
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 1 });

    // call
    const res = await JobsService.getAll({ filter: {}, projection: { _id: 0, id: 1 } }, _ctx, null);

    // check: its inner jobs, then the job
    chai.expect(stubPutAll.firstCall.args[2].state).to.equal('cancelled');
    chai.expect(stubPut.secondCall.args[1]).to.equal('job1');
    chai.expect(stubPut.secondCall.args[2].state).to.equal('cancelled');

    // check: the list, on the primary
    chai.expect(stubGetAll.lastCall.args[3]).to.deep.equal({ readPreference: 'primary' });
    chai.expect(res).to.deep.equal({ status: 200, value: [{ id: 'job1' }] });
  }).timeout(10000);

  /**
   * the jobs without activity can not be read or cancelled: logged, the list is still given
   */
  it('should give the list when the jobs without activity can not be cancelled', async () => {
    const list = { status: 200, value: [{ id: 'job1' }] };
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    const stubPut = sinon.stub(DbOpsUtils, 'put');

    // case: they can not be read
    stubGetAll.onCall(0).resolves(fail);
    stubGetAll.onCall(1).resolves(list);
    chai.expect(await JobsService.getAll({ filter: {} }, _ctx)).to.deep.equal(list);

    // case: the first one can not be cancelled, the second one has an activity meanwhile (its filter matches nothing)
    stubGetAll.onCall(2).resolves({ status: 200, value: [{ id: 'job1' }, { id: 'job2' }] });
    stubGetAll.onCall(3).resolves(list);
    stubPut.onFirstCall().resolves(fail);
    stubPut.onSecondCall().resolves({ status: 409, error: { message: 'Not changed' } });
    chai.expect(await JobsService.getAll({ filter: {} }, _ctx)).to.deep.equal(list);
    chai.expect(stubPut.args.map(([, id]) => id)).to.deep.equal(['job1', 'job2']);
  }).timeout(10000);

  /**
   * a request without a school, or not valid, or a read that fails
   */
  it('should answer the failures', async () => {
    const noTenant = { ..._ctx, tenantID: undefined };
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves(none);
    const stubCount = sinon.stub(DbOpsUtils, 'getAllCount');

    // case: no school
    for (const fn of ['getAllForReq', 'getAll', 'getAllCount']) {
      const res = await JobsService[fn]({}, noTenant);
      chai.expect(res.status, fn).to.equal(400);
      chai.expect(res.error.message, fn).to.equal('Missing tenant');
    }
    chai.expect(stubGetAll.callCount + stubCount.callCount).to.equal(0);

    // case: a filter that is not allowed
    const resFilter = await JobsService.getAllForReq({ query: { expiresAt: '1' } }, _ctx);
    chai.expect(resFilter.status).to.equal(400);

    // case: the count fails, then the list
    stubCount.resolves(fail);
    chai.expect(await JobsService.getAllForReq({ query: {} }, _ctx)).to.deep.equal(fail);
    stubGetAll.resolves(fail);
    chai.expect(await JobsService.getAllForReq({ query: {} }, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
