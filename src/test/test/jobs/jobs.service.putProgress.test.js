const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

/**
 * the progress of the inner jobs, with stubs: what is written and the failures (what the database makes of it:
 * functional.jobs.test.js)
 * the job resync has the inner job groups (60 of it), which has the inner job names (50 of groups, so 30 of the job)
 */
describe('Jobs Service putProgress', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const conflict = { status: 409, error: { message: 'Not changed', error: new Error('Not changed') } };
  const ok = { status: 200, value: { id: 'dummy' } };

  // names before the update: 20 percent
  const names = { id: 'names1', jobID: 'job1', parentID: 'groups1', quota: 50, jobQuota: 30, state: 'inprogress' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * names goes from 20 to 60: one conditional write, then its parents get what it gained (groups 20, the job 12); no
   * inner job is read
   */
  it('should putProgress with success', async () => {
    // stub
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 20 } });
    const stubValues = sinon.stub(DbOpsUtils, 'getAllValues');

    // call
    const res = await JobsService.putProgress('names1', { percentage: 60 }, _ctx);

    // check: the inner job, only when it did not end; its percentage never goes back; the object before the write
    const [config, objID, objInfo, , , options] = stubPut.firstCall.args;
    chai.expect([config.serviceName, config.returnDocument, objID]).to.deep.equal(['jobs-inner', 'before', 'names1']);
    chai.expect(objInfo).to.deep.equal({ state: 'inprogress' });
    chai.expect(options).to.deep.equal({
      filter: { hasInnerJobs: false, state: { $in: ['notstarted', 'started', 'inprogress'] } },
      max: { percentage: 60 },
    });

    // check: its parents
    const parents = stubPut.args.slice(1).map(([c, id, info, , , o]) => [c.serviceName, id, info.state, o.inc]);
    chai.expect(parents).to.deep.equal([
      ['jobs', 'job1', 'inprogress', { percentage: 12 }],
      ['jobs-inner', 'groups1', 'inprogress', { percentage: 20 }],
    ]);
    chai.expect(stubValues.callCount).to.equal(0);
    chai
      .expect(res)
      .to.deep.equal({ status: 200, value: { id: 'names1', jobID: 'job1', state: 'inprogress', percentage: 60 } });
  }).timeout(10000);

  /**
   * a smaller percentage changes nothing, but it is an activity: the parents are written with nothing more
   */
  it('should putProgress count a smaller percentage as an activity', async () => {
    // stub: names has 60 already
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 60 } });

    // call
    const res = await JobsService.putProgress('names1', { percentage: 50 }, _ctx);

    // check
    chai.expect(res.value.percentage).to.equal(60);
    chai.expect(stubPut.args.slice(1).map((args) => args[5].inc.percentage)).to.deep.equal([0, 0]);
  }).timeout(10000);

  /**
   * started is before in progress: it does not take back an inner job in progress, only its activity is counted; with a
   * percentage it is in progress
   */
  it('should putProgress not go back to started', async () => {
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);

    // case: in progress already (the first write matches nothing)
    stubPut.onCall(0).resolves(conflict);
    stubPut.onCall(1).resolves({ status: 200, value: { ...names, percentage: 20 } });
    let res = await JobsService.putProgress('names1', { state: 'started' }, _ctx);
    chai.expect(stubPut.firstCall.args[5].filter.state).to.deep.equal({ $in: ['notstarted', 'started'] });
    chai.expect(stubPut.secondCall.args[2]).to.deep.equal({});
    chai.expect(res.value.state).to.equal('inprogress');
    chai.expect(res.value.percentage).to.equal(20);

    // case: started with a percentage
    stubPut.resetHistory();
    stubPut.onCall(0).resolves({ status: 200, value: { ...names, state: 'notstarted', percentage: 0 } });
    res = await JobsService.putProgress('names1', { state: 'started', percentage: 5 }, _ctx);
    chai.expect(stubPut.firstCall.args[2]).to.deep.equal({ state: 'inprogress' });
    chai.expect(res.value.state).to.equal('inprogress');

    // case: started for the first time
    stubPut.resetHistory();
    stubPut.onCall(0).resolves({ status: 200, value: { ...names, state: 'notstarted', percentage: 0 } });
    res = await JobsService.putProgress('names1', { state: 'started' }, _ctx);
    chai.expect(res.value.state).to.equal('started');
  }).timeout(10000);

  /**
   * names ends: groups ends when all its inner jobs ended, then the job; the states are read on the primary
   */
  it('should putProgress end the parents after the last inner job', async () => {
    // stub: names was at 20; in groups all succeeded, in the job one was cancelled
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 20 } });
    const stubValues = sinon.stub(DbOpsUtils, 'getAllValues');
    stubValues.onFirstCall().resolves({ status: 200, value: ['success'] });
    stubValues.onSecondCall().resolves({ status: 200, value: ['success', 'cancelled'] });

    // call: a success is 100 percent
    const res = await JobsService.putProgress('names1', { state: 'success', percentage: 80 }, _ctx);

    // check: the states asked
    const asked = stubValues.args.map(([, field, filter, , options]) => [field, filter.filter, options]);
    const primary = { readPreference: 'primary' };
    chai.expect(asked).to.deep.equal([
      ['state', { jobID: 'job1', parentID: 'groups1' }, primary],
      ['state', { jobID: 'job1', parentID: 'job1' }, primary],
    ]);

    // check: the ends, only of the parents that did not end
    const ends = stubPut.args.slice(3).map(([c, id, info]) => [c.serviceName, id, info]);
    chai.expect(ends).to.deep.equal([
      ['jobs-inner', 'groups1', { state: 'success', percentage: 100 }],
      ['jobs', 'job1', { state: 'cancelled' }],
    ]);
    chai.expect(stubPut.lastCall.args[5].filter.state).to.deep.equal({ $in: ['notstarted', 'started', 'inprogress'] });
    chai.expect(res.value).to.deep.equal({ id: 'names1', jobID: 'job1', state: 'success', percentage: 100 });
  }).timeout(10000);

  /**
   * names ends while another inner job of groups goes on: nothing else ends
   */
  it('should putProgress not end a parent with an inner job that goes on', async () => {
    // stub
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 20 } });
    const stubValues = sinon
      .stub(DbOpsUtils, 'getAllValues')
      .resolves({ status: 200, value: ['failed', 'inprogress'] });

    // call
    const res = await JobsService.putProgress('names1', { state: 'failed' }, _ctx);

    // check: names and the activity of its parents
    chai.expect(res.value).to.deep.equal({ id: 'names1', jobID: 'job1', state: 'failed', percentage: 20 });
    chai.expect(stubPut.callCount).to.equal(3);
    chai.expect(stubValues.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * an inner job that ended is not changed: the same end again is accepted (the answer of the first one was lost) and
   * its parents are checked again, another one is refused (409: the caller stops)
   */
  it('should putProgress not change an inner job that ended', async () => {
    // stub: names ended with a success
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    const ended = { id: 'names1', jobID: 'job1', parentID: 'job1', state: 'success', percentage: 100 };
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: ended });
    const stubValues = sinon.stub(DbOpsUtils, 'getAllValues').resolves({ status: 200, value: ['success'] });

    // case: the same end; the job has ended too (its write matches nothing)
    const res = await JobsService.putProgress('names1', { state: 'success' }, _ctx);
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.deep.equal({ id: 'names1', jobID: 'job1', state: 'success', percentage: 100 });
    chai.expect(stubGetOne.firstCall.args[4]).to.deep.equal({ readPreference: 'primary' });
    chai.expect(stubValues.callCount).to.equal(1);
    chai.expect(stubPut.lastCall.args[1]).to.equal('job1');

    // case: another state
    const resOther = await JobsService.putProgress('names1', { percentage: 50 }, _ctx);
    chai.expect(resOther.status).to.equal(409);
    chai.expect(resOther.error.message).to.equal('The inner job names1 has ended: success');

    // case: an inner job that has inner jobs
    stubGetOne.resolves({ status: 200, value: { id: 'groups1', state: 'inprogress', hasInnerJobs: true } });
    const resParent = await JobsService.putProgress('groups1', { percentage: 50 }, _ctx);
    chai.expect(resParent.status).to.equal(400);
    chai.expect(resParent.error.message).to.equal('The progress of the inner job groups1 comes from its inner jobs');

    // case: it can not be read
    stubGetOne.resolves(fail);
    chai.expect(await JobsService.putProgress('names1', { percentage: 50 }, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the job ended while the progress was written (it was cancelled): the job stays as it ended
   */
  it('should putProgress not change a job that ended meanwhile', async () => {
    // stub: names is written, its parent (the job) matches nothing
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, parentID: 'job1', percentage: 20 } });

    // call
    const res = await JobsService.putProgress('names1', { percentage: 50 }, _ctx);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubPut.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * a request that is not valid, or a call that fails
   */
  it('should answer the failures', async () => {
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(fail);
    const stubValues = sinon.stub(DbOpsUtils, 'getAllValues').resolves(fail);

    // case: no school, an empty change
    const resTenant = await JobsService.putProgress('names1', { percentage: 5 }, { ..._ctx, tenantID: undefined });
    chai.expect(resTenant.error.message).to.equal('Missing tenant');
    const resSchema = await JobsService.putProgress('names1', {}, _ctx);
    chai.expect(resSchema.status).to.equal(400);
    chai.expect(stubPut.callCount).to.equal(0);

    // case: the inner job can not be written
    chai.expect(await JobsService.putProgress('names1', { percentage: 5 }, _ctx)).to.deep.equal(fail);

    // case: a parent can not be written
    stubPut.onSecondCall().resolves({ status: 200, value: { ...names, percentage: 0 } });
    chai.expect(await JobsService.putProgress('names1', { percentage: 5 }, _ctx)).to.deep.equal(fail);

    // case: the states can not be read, a parent can not be ended
    stubPut.reset();
    stubPut.resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 0 } });
    chai.expect(await JobsService.putProgress('names1', { state: 'success' }, _ctx)).to.deep.equal(fail);
    stubPut.reset();
    stubPut.resolves(ok);
    stubPut.onFirstCall().resolves({ status: 200, value: { ...names, percentage: 0 } });
    stubPut.onCall(3).resolves(fail);
    stubValues.resolves({ status: 200, value: ['success'] });
    chai.expect(await JobsService.putProgress('names1', { state: 'success' }, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
