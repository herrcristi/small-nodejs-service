const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

/**
 * a job that is ended before its inner jobs, with stubs (with the database: functional.jobs.test.js)
 */
describe('Jobs Service putState', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const notEnded = { $in: ['notstarted', 'started', 'inprogress'] };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a job is cancelled: its inner jobs without inner jobs take the state, then their parents and the job take theirs
   */
  it('should putState with success', async () => {
    // stub: a job in progress, the inner job groups1 has inner jobs, one of them failed before
    const stubGetOne = sinon
      .stub(DbOpsUtils, 'getOne')
      .resolves({ status: 200, value: { id: 'job1', state: 'started' } });
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 3 });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'groups1' }] });
    sinon.stub(DbOpsUtils, 'getAllValues').resolves({ status: 200, value: ['success', 'failed', 'cancelled'] });
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'dummy' } });

    // call
    const res = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);

    // check: only what did not end
    chai.expect(stubGetOne.firstCall.args[4]).to.deep.equal({ readPreference: 'primary' });
    chai
      .expect(stubPutAll.firstCall.args.slice(1, 3))
      .to.deep.equal([{ filter: { jobID: 'job1', state: notEnded, hasInnerJobs: false } }, { state: 'cancelled' }]);
    chai
      .expect(stubGetAll.firstCall.args[1].filter)
      .to.deep.equal({ jobID: 'job1', state: notEnded, hasInnerJobs: true });

    // check: failed is stronger than cancelled
    chai.expect(stubPut.args.map(([, id, info]) => [id, info])).to.deep.equal([
      ['groups1', { state: 'failed' }],
      ['job1', { state: 'failed' }],
    ]);
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'job1', state: 'failed' } });
  }).timeout(10000);

  /**
   * a job that ended is not changed: the same state again is accepted, another one is refused
   */
  it('should putState not change a job that ended', async () => {
    // stub: no write is expected
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { id: 'job1', state: 'cancelled' } });
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll');

    // call
    const resSame = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);
    const resOther = await JobsService.putState('job1', { state: 'failed' }, _ctx);

    // check
    chai.expect(resSame).to.deep.equal({ status: 200, value: { id: 'job1', state: 'cancelled' } });
    chai.expect(resOther.status).to.equal(409);
    chai.expect(resOther.error.message).to.equal('The job job1 has ended: cancelled');
    chai.expect(stubPutAll.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a job whose inner jobs are gone does not become a success
   */
  it('should putState cancel a job without inner jobs left', async () => {
    // stub: no inner jobs
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { id: 'job1', state: 'started' } });
    sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 0 });
    sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });
    sinon.stub(DbOpsUtils, 'getAllValues').resolves({ status: 200, value: [] });
    sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'job1' } });

    // call
    const res = await JobsService.putState('job1', { state: 'cancelled' }, _ctx);

    // check
    chai.expect(res.value).to.deep.equal({ id: 'job1', state: 'cancelled' });
  }).timeout(10000);

  /**
   * a request that is not valid, or a call that fails
   */
  it('should answer the failures', async () => {
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves(fail);
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves(fail);
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves(fail);
    sinon.stub(DbOpsUtils, 'getAllValues').resolves(fail);
    const putState = async () => await JobsService.putState('job1', { state: 'cancelled' }, _ctx);

    // case: no school, a state that is not an end
    const resTenant = await JobsService.putState('job1', { state: 'cancelled' }, { ..._ctx, tenantID: undefined });
    chai.expect(resTenant.error.message).to.equal('Missing tenant');
    const resSchema = await JobsService.putState('job1', { state: 'inprogress' }, _ctx);
    chai.expect(resSchema.status).to.equal(400);
    chai.expect(stubGetOne.callCount).to.equal(0);

    // case: the job, its inner jobs, the ones with inner jobs, or their states can not be read or written
    chai.expect(await putState()).to.deep.equal(fail);
    stubGetOne.resolves({ status: 200, value: { id: 'job1', state: 'started' } });
    chai.expect(await putState()).to.deep.equal(fail);
    stubPutAll.resolves({ status: 200, value: 1 });
    chai.expect(await putState()).to.deep.equal(fail);
    stubGetAll.resolves({ status: 200, value: [{ id: 'groups1' }] });
    chai.expect(await putState()).to.deep.equal(fail);
  }).timeout(10000);
});
