const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const EventsRest = require('../../../services/rest/events.rest.js');
const JobsService = require('../../../services/jobs/jobs.service.js');

/**
 * a job that is cancelled by an admin (putState, patchState), with stubs (with the database: functional.jobs.test.js)
 */
describe('Jobs Service putState', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1', userID: 'u1', username: 'jane' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const notEnded = { $in: ['notstarted', 'started', 'inprogress'] };

  const job = { id: 'job1', type: 'job', state: 'inprogress', percentage: 18, _lang_en: { title: 'Fix the school' } };

  /**
   * the reads of the inner jobs: the ones that have inner jobs, or the inner jobs of a parent, with their states
   */
  const stubInnerJobs = (parents, states) => {
    return sinon.stub(DbOpsUtils, 'getAll').callsFake((config, { filter }) => {
      return {
        status: 200,
        value: filter.parentID ? states.map((state) => ({ state, percentage: 18, parentQuota: 50 })) : parents,
      };
    });
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * its inner jobs without inner jobs are cancelled, then their parents and the job take their state from them; an event
   * tells who did it; a patch is the same change
   */
  it('should cancel a job', async () => {
    const calls = {
      putState: () => JobsService.putState('job1', { state: 'cancelled' }, _ctx),
      patchState: () => JobsService.patchState('job1', { set: { state: 'cancelled' } }, _ctx),
    };
    for (const [name, call] of Object.entries(calls)) {
      // stub: a job in progress, the inner job groups1 has inner jobs
      const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
      stubGetOne.onFirstCall().resolves({ status: 200, value: job });
      stubGetOne.onSecondCall().resolves({ status: 200, value: { id: 'job1', state: 'inprogress', percentage: 18 } });
      const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 3 });
      const stubGetAll = stubInnerJobs([{ id: 'groups1' }], ['success', 'cancelled']);
      const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'dummy' } });
      const stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').resolves();

      // call
      const res = await call();

      // check: only what did not end
      chai.expect(stubGetOne.firstCall.args[4]).to.deep.equal({ readPreference: 'primary' });
      const [, lastFilter, lastInfo] = stubPutAll.firstCall.args;
      chai.expect(lastFilter).to.deep.equal({ filter: { jobID: 'job1', state: notEnded, hasInnerJobs: false } });
      chai.expect(lastInfo.state).to.equal('cancelled');
      const parentsFilter = stubGetAll.firstCall.args[1].filter;
      chai.expect(parentsFilter).to.deep.equal({ jobID: 'job1', state: notEnded, hasInnerJobs: true });

      // check: the activity of the job, then the ends
      chai.expect(stubPut.args.map(([, id, info]) => [id, info.state])).to.deep.equal([
        ['job1', undefined],
        ['groups1', 'cancelled'],
        ['job1', 'cancelled'],
      ]);
      const value = { id: 'job1', jobID: 'job1', state: 'cancelled', percentage: 18 };
      chai.expect(res, name).to.deep.equal({ status: 200, value });

      // check: the event
      const target = { id: 'job1', type: 'job', name: 'Fix the school' };
      chai.expect(stubEvent.args).to.deep.equal([['jobs', 'cancel', target, { state: 'cancelled' }, _ctx]]);
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * failed is stronger than cancelled: a job with an inner job that failed before is failed
   */
  it('should cancel a job that is failed', async () => {
    // stub
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: job });
    sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 1 });
    stubInnerJobs([], ['failed', 'cancelled']);
    sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'dummy' } });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves();

    // call
    const res = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);

    // check
    chai.expect(res.value.state).to.equal('failed');
  }).timeout(10000);

  /**
   * a job that ended is not changed: cancelled already is accepted (without another event), another end is refused
   */
  it('should not cancel a job that ended', async () => {
    // stub: no call is expected
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll');
    const stubEvent = sinon.stub(EventsRest, 'raiseEventForObject');

    // case: cancelled
    stubGetOne.resolves({ status: 200, value: { ...job, state: 'cancelled' } });
    const resCancelled = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);
    chai.expect(resCancelled.status).to.equal(200);
    chai.expect(resCancelled.value.state).to.equal('cancelled');

    // case: a success
    stubGetOne.resolves({ status: 200, value: { ...job, state: 'success' } });
    const resSuccess = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);
    chai.expect(resSuccess.status).to.equal(409);
    chai.expect(resSuccess.error.message).to.equal('The job job1 has ended: success');
    chai.expect(stubPutAll.callCount + stubEvent.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a request that is not valid (an admin only cancels), or a call that fails: no event
   */
  it('should answer the failures', async () => {
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves(fail);
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'dummy' } });
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves(fail);
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves(fail);
    const stubEvent = sinon.stub(EventsRest, 'raiseEventForObject');
    const putState = async () => await JobsService.putState('job1', { state: 'cancelled' }, _ctx);

    // case: no school, a change that is not a cancel
    const resTenant = await JobsService.putState('job1', { state: 'cancelled' }, { ..._ctx, tenantID: undefined });
    chai.expect(resTenant.error.message).to.equal('Missing tenant');
    for (const objInfo of [{}, { state: 'failed' }, { state: 'cancelled', percentage: 50 }]) {
      chai.expect((await JobsService.putState('job1', objInfo, _ctx)).status).to.equal(400);
      chai.expect((await JobsService.patchState('job1', { set: objInfo }, _ctx)).status).to.equal(400);
    }
    chai.expect(stubGetOne.callCount).to.equal(0);

    // case: the job, its inner jobs, the ones with inner jobs, or their states can not be read or set
    chai.expect(await putState()).to.deep.equal(fail);
    stubGetOne.resolves({ status: 200, value: job });
    stubPut.onFirstCall().resolves(fail);
    chai.expect(await putState()).to.deep.equal(fail);
    chai.expect(await putState()).to.deep.equal(fail);
    stubPutAll.resolves({ status: 200, value: 1 });
    chai.expect(await putState()).to.deep.equal(fail);
    stubGetAll.withArgs(sinon.match.any, sinon.match({ projection: { id: 1 } })).resolves({
      status: 200,
      value: [{ id: 'groups1' }],
    });
    chai.expect(await putState()).to.deep.equal(fail);
    chai.expect(stubEvent.callCount).to.equal(0);
  }).timeout(10000);
});
