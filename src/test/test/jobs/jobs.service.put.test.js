const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

/**
 * a change of a job or of an inner job (put, patch), with stubs: what is set and the failures (what the database
 * makes of it: functional.jobs.test.js)
 * the job resync has the inner job groups (60 of it), which has the inner job names (50 of groups, so 30 of the job)
 */
describe('Jobs Service put', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
  const conflict = { status: 409, error: { message: 'Not changed', error: new Error('Not changed') } };
  const notFound = { status: 404, error: { message: 'Not found', error: new Error('Not found') } };
  const ok = { status: 200, value: { id: 'dummy' } };
  const notEnded = { $in: ['notstarted', 'started', 'inprogress'] };

  // names after its change
  const names = { id: 'names1', jobID: 'job1', parentID: 'groups1', state: 'inprogress', percentage: 60 };
  const getNames = (changes) => ({ status: 200, value: { ...names, ...changes } });

  // the inner jobs of a parent, as they are read: [state, percentage, parentQuota]
  const getInnerJobs = (...innerJobs) => {
    const value = innerJobs.map(([state, percentage, parentQuota]) => ({ state, percentage, parentQuota }));
    return { status: 200, value };
  };

  // the parents as they are set: [collection, id, state, percentage]
  const getParents = (stubPut) => {
    return stubPut.args.slice(1).map(([c, id, info, , , o]) => [c.serviceName, id, info.state, o.max.percentage]);
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * names goes to 60: it is set, then each parent is set from its inner jobs, the nearest first (groups 30, the job 18);
   * nothing is incremented; a patch is the same change
   */
  it('should put and patch the progress of an inner job', async () => {
    const calls = {
      put: () => JobsService.put('names1', { percentage: 60 }, _ctx),
      patch: () => JobsService.patch('names1', { set: { percentage: 60 } }, _ctx),
    };
    for (const [name, call] of Object.entries(calls)) {
      // stub: the inner jobs of groups (names, members), then the ones of the job (students, groups)
      const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
      stubPut.onFirstCall().resolves(getNames());
      const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
      stubGetAll.onFirstCall().resolves(getInnerJobs(['inprogress', 60, 50], ['notstarted', 0, 50]));
      stubGetAll.onSecondCall().resolves(getInnerJobs(['notstarted', 0, 40], ['inprogress', 30, 60]));

      // call
      const res = await call();

      // check: the inner job, only when it did not end; its percentage never goes back
      const [config, objID, objInfo, , , options] = stubPut.firstCall.args;
      chai.expect([config.serviceName, objID, objInfo.state]).to.deep.equal(['jobs-inner', 'names1', 'inprogress']);
      chai.expect(objInfo).to.not.have.property('percentage');
      chai.expect(options).to.deep.equal({ filter: { hasInnerJobs: false, state: notEnded }, max: { percentage: 60 } });

      // check: the inner jobs of each parent are read on the primary, after the previous change
      const projection = { _id: 0, state: 1, percentage: 1, parentQuota: 1 };
      chai.expect(stubGetAll.args.map(([, filter]) => filter)).to.deep.equal([
        { filter: { jobID: 'job1', parentID: 'groups1' }, projection },
        { filter: { jobID: 'job1', parentID: 'job1' }, projection },
      ]);
      stubGetAll.args.forEach((args) => chai.expect(args[3]).to.deep.equal({ readPreference: 'primary' }));
      sinon.assert.callOrder(stubPut, stubGetAll, stubPut, stubGetAll, stubPut);

      // check: the parents, only the ones that did not end; their percentage never goes back
      chai.expect(getParents(stubPut), name).to.deep.equal([
        ['jobs-inner', 'groups1', 'inprogress', 30],
        ['jobs', 'job1', 'inprogress', 18],
      ]);
      chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { state: notEnded }, max: { percentage: 18 } });
      const value = { id: 'names1', jobID: 'job1', state: 'inprogress', percentage: 60 };
      chai.expect(res, name).to.deep.equal({ status: 200, value });
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * a smaller percentage changes nothing, but it is an activity: the parents are set again with what they have
   */
  it('should put count a smaller percentage as an activity', async () => {
    // stub: names has 60 already, it is an inner job of the job
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves(getNames({ parentID: 'job1' }));
    sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['inprogress', 60, 100]));

    // call
    const res = await JobsService.put('names1', { percentage: 50 }, _ctx);

    // check
    chai.expect(res.value.percentage).to.equal(60);
    chai.expect(getParents(stubPut)).to.deep.equal([['jobs', 'job1', 'inprogress', 60]]);
  }).timeout(10000);

  /**
   * only the message: the state and the percentage stay, also for an inner job that has inner jobs; the parents of an
   * inner job that did not start do not start either
   */
  it('should put only the message', async () => {
    // stub
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves(getNames({ state: 'notstarted', percentage: 0 }));
    sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['notstarted', 0, 100]));

    // call
    const objInfo = { messageID: 'waiting for {school}', params: { school: 'North' } };
    const res = await JobsService.put('names1', objInfo, _ctx);

    // check
    const [, , objSet, , , options] = stubPut.firstCall.args;
    chai.expect(objSet).to.include({ messageID: objInfo.messageID, '_lang_en.message': 'waiting for North' });
    chai.expect(objSet.params).to.deep.equal({ school: 'North' });
    chai.expect(objSet).to.not.have.property('state');
    chai.expect(options.filter).to.deep.equal({ state: notEnded });
    chai.expect(stubPut.args.slice(1).map((args) => args[2])).to.deep.equal([{}, {}]);
    chai.expect(res.value).to.include({ state: 'notstarted', percentage: 0 });
  }).timeout(10000);

  /**
   * started is before in progress: it does not take back an inner job in progress, only the rest of the change is set
   */
  it('should put not go back to started', async () => {
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['inprogress', 20, 100]));

    // case: in progress already (the first filter matches nothing)
    stubPut.onCall(0).resolves(conflict);
    stubPut.onCall(1).resolves(getNames({ percentage: 20 }));
    let res = await JobsService.put('names1', { state: 'started', messageID: 'again' }, _ctx);
    chai.expect(stubPut.firstCall.args[5].filter).to.deep.equal({ hasInnerJobs: false, state: 'notstarted' });
    chai.expect(stubPut.secondCall.args[2].messageID).to.equal('again');
    chai.expect(stubPut.secondCall.args[2]).to.not.have.property('state');
    chai.expect(res.value).to.include({ state: 'inprogress', percentage: 20 });

    // case: started for the first time
    stubPut.resetHistory();
    stubPut.onCall(0).resolves(getNames({ state: 'started', percentage: 0 }));
    res = await JobsService.put('names1', { state: 'started' }, _ctx);
    chai.expect(res.value.state).to.equal('started');
  }).timeout(10000);

  /**
   * names ends: groups ends when all its inner jobs ended, then the job
   */
  it('should put end the parents after the last inner job', async () => {
    // stub: in groups all succeeded, in the job one was cancelled
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves(getNames({ state: 'success', percentage: 100 }));
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    stubGetAll.onFirstCall().resolves(getInnerJobs(['success', 100, 50], ['success', 100, 50]));
    stubGetAll.onSecondCall().resolves(getInnerJobs(['cancelled', 10, 40], ['success', 100, 60]));

    // call: a success is 100 percent
    const res = await JobsService.put('names1', { state: 'success', percentage: 80 }, _ctx);

    // check
    chai.expect(stubPut.firstCall.args[5].max).to.deep.equal({ percentage: 100 });
    chai.expect(getParents(stubPut)).to.deep.equal([
      ['jobs-inner', 'groups1', 'success', 100],
      ['jobs', 'job1', 'cancelled', 64],
    ]);
    chai.expect(res.value).to.deep.equal({ id: 'names1', jobID: 'job1', state: 'success', percentage: 100 });
  }).timeout(10000);

  /**
   * names ends while another inner job of groups goes on: nothing else ends
   */
  it('should put not end a parent with an inner job that goes on', async () => {
    // stub
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.onFirstCall().resolves(getNames({ state: 'failed', percentage: 20 }));
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');
    stubGetAll.onFirstCall().resolves(getInnerJobs(['failed', 20, 50], ['inprogress', 0, 50]));
    stubGetAll.onSecondCall().resolves(getInnerJobs(['notstarted', 0, 40], ['inprogress', 10, 60]));

    // call
    const res = await JobsService.put('names1', { state: 'failed' }, _ctx);

    // check
    chai.expect(res.value).to.deep.equal({ id: 'names1', jobID: 'job1', state: 'failed', percentage: 20 });
    chai.expect(getParents(stubPut)).to.deep.equal([
      ['jobs-inner', 'groups1', 'inprogress', 10],
      ['jobs', 'job1', 'inprogress', 6],
    ]);
  }).timeout(10000);

  /**
   * an inner job that succeeded is not changed: the same end again is accepted (the answer of the first one was lost) and
   * its parents are checked again; a progress that comes after it changes nothing (200, as any progress that is not
   * further); another end or a message is refused (409, which never tells a caller to stop)
   */
  it('should put not change an inner job that ended', async () => {
    // stub: names ended with a success, the job has ended too (their filters match nothing)
    sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    const ended = { ...names, parentID: 'job1', state: 'success', percentage: 100, hasInnerJobs: false };
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: ended });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['success', 100, 100]));

    // case: the same end
    const res = await JobsService.put('names1', { state: 'success' }, _ctx);
    const value = { id: 'names1', jobID: 'job1', state: 'success', percentage: 100 };
    chai.expect(res).to.deep.equal({ status: 200, value });
    chai.expect(stubGetOne.firstCall.args[4]).to.deep.equal({ readPreference: 'primary' });
    chai.expect(stubGetAll.callCount).to.equal(1);

    // case: a progress, the same or smaller
    for (const objInfo of [{ percentage: 100 }, { percentage: 50 }, { state: 'started' }]) {
      chai.expect(await JobsService.put('names1', objInfo, _ctx)).to.deep.equal({ status: 200, value });
    }

    // case: another end, a message
    for (const objInfo of [{ state: 'failed' }, { state: 'cancelled' }, { messageID: 'late' }]) {
      const resOther = await JobsService.put('names1', objInfo, _ctx);
      chai.expect(resOther.status).to.equal(409);
      chai.expect(resOther.error.message).to.equal('The inner job names1 has ended: success');
    }

    // case: the progress of an inner job that has inner jobs
    stubGetOne.resolves({ status: 200, value: { id: 'groups1', state: 'inprogress', hasInnerJobs: true } });
    const resParent = await JobsService.put('groups1', { percentage: 50 }, _ctx);
    chai.expect(resParent.status).to.equal(400);
    chai.expect(resParent.error.message).to.equal('The progress of the inner job groups1 comes from its inner jobs');

    // case: it can not be read
    stubGetOne.resolves(fail);
    chai.expect(await JobsService.put('names1', { percentage: 50 }, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * an inner job that was cancelled: every change answers 410, so its caller stops; only its cancel again is accepted
   */
  it('should put tell the caller that it was cancelled', async () => {
    // stub: names was cancelled (its filter matches nothing)
    sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    const cancelled = { ...names, parentID: 'job1', state: 'cancelled', percentage: 20, hasInnerJobs: false };
    sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: cancelled });
    sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['cancelled', 20, 100]));

    // case: any change
    const changes = [{ percentage: 20 }, { state: 'started' }, { state: 'success' }, { state: 'failed' }];
    for (const objInfo of [...changes, { messageID: 'late' }]) {
      const res = await JobsService.put('names1', objInfo, _ctx);
      chai.expect(res.status, JSON.stringify(objInfo)).to.equal(410);
      chai.expect(res.error.message).to.equal('The inner job names1 has ended: cancelled');
    }

    // case: the same end
    const resSame = await JobsService.put('names1', { state: 'cancelled' }, _ctx);
    chai.expect(resSame.status).to.equal(200);
    chai.expect(resSame.value).to.include({ state: 'cancelled', percentage: 20 });
  }).timeout(10000);

  /**
   * the id of a job: its texts are changed, it ends before its inner jobs; its progress comes from them
   */
  it('should put a job', async () => {
    // stub: no inner job has this id
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(ok);
    stubPut.withArgs(sinon.match({ serviceName: 'jobs-inner' })).resolves(notFound);
    const job = { id: 'job1', state: 'inprogress', percentage: 18.004 };
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: job });
    const stubPutAll = sinon.stub(DbOpsUtils, 'putAll').resolves({ status: 200, value: 3 });
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll');

    // case: its message
    let res = await JobsService.put('job1', { messageID: 'the groups' }, _ctx);
    const value = { id: 'job1', jobID: 'job1', state: 'inprogress', percentage: 18 };
    chai.expect(res).to.deep.equal({ status: 200, value });
    chai.expect(stubPut.lastCall.args[2]).to.include({ messageID: 'the groups', '_lang_en.message': 'the groups' });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { state: notEnded } });

    // case: its progress
    for (const objInfo of [{ percentage: 50 }, { state: 'inprogress' }, { state: 'success' }]) {
      res = await JobsService.put('job1', objInfo, _ctx);
      chai.expect(res.status).to.equal(400);
      chai.expect(res.error.message).to.equal('The progress of the job job1 comes from its inner jobs');
    }

    // case: it failed, with a message
    stubGetAll.onFirstCall().resolves({ status: 200, value: [] });
    stubGetAll.onSecondCall().resolves(getInnerJobs(['success', 100, 40], ['failed', 0.01, 60]));
    res = await JobsService.put('job1', { state: 'failed', messageID: 'no connection' }, _ctx);
    chai.expect(res.value).to.deep.equal({ ...value, state: 'failed', percentage: 40.01 });
    chai.expect(stubPutAll.firstCall.args[2].state).to.equal('failed');

    // case: it has ended: the same end again, another change
    stubGetOne.resolves({ status: 200, value: { ...job, state: 'failed' } });
    res = await JobsService.put('job1', { state: 'failed' }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { ...value, state: 'failed' } });
    res = await JobsService.put('job1', { messageID: 'late' }, _ctx);
    chai.expect(res.status).to.equal(409);
    chai.expect(res.error.message).to.equal('The job job1 has ended: failed');
    chai.expect(stubPutAll.callCount).to.equal(1);

    // case: it was cancelled
    stubGetOne.resolves({ status: 200, value: { ...job, state: 'cancelled' } });
    res = await JobsService.put('job1', { messageID: 'late' }, _ctx);
    chai.expect(res.status).to.equal(410);
    chai.expect(res.error.message).to.equal('The job job1 has ended: cancelled');
  }).timeout(10000);

  /**
   * the job is cancelled between its read and its change: the answer is the one of a cancelled job
   */
  it('should put tell that a job was cancelled meanwhile', async () => {
    // stub: in progress when it is read, then cancelled
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    stubPut.onFirstCall().resolves(notFound); // no inner job has this id
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    stubGetOne.onFirstCall().resolves({ status: 200, value: { id: 'job1', state: 'inprogress', percentage: 18 } });
    stubGetOne.onSecondCall().resolves({ status: 200, value: { id: 'job1', state: 'cancelled', percentage: 18 } });

    // call
    const res = await JobsService.put('job1', { messageID: 'the groups' }, _ctx);

    // check
    chai.expect(res.status).to.equal(410);
    chai.expect(stubPut.callCount).to.equal(2);
    chai.expect(stubGetOne.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * the job ended while the progress was set (it was cancelled): the job stays as it ended
   */
  it('should put not change a job that ended meanwhile', async () => {
    // stub: names is set, its parent (the job) matches nothing
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(conflict);
    stubPut.onFirstCall().resolves(getNames({ parentID: 'job1' }));
    sinon.stub(DbOpsUtils, 'getAll').resolves(getInnerJobs(['inprogress', 60, 100]));

    // call
    const res = await JobsService.put('names1', { percentage: 50 }, _ctx);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubPut.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * a request that is not valid, or a call that fails
   */
  it('should answer the failures', async () => {
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves(fail);
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves(fail);
    const noTenant = { ..._ctx, tenantID: undefined };

    // case: no school, an empty change
    const requests = [
      { fn: 'put', body: { percentage: 5 }, empty: {} },
      { fn: 'patch', body: { set: { percentage: 5 } }, empty: { set: {} } },
    ];
    for (const { fn, body, empty } of requests) {
      const resTenant = await JobsService[fn]('names1', body, noTenant);
      chai.expect(resTenant.error.message, fn).to.equal('Missing tenant');
      const resSchema = await JobsService[fn]('names1', empty, _ctx);
      chai.expect(resSchema.status, fn).to.equal(400);
    }
    chai.expect(stubPut.callCount).to.equal(0);

    // case: the inner job can not be set
    chai.expect(await JobsService.put('names1', { percentage: 5 }, _ctx)).to.deep.equal(fail);

    // case: the inner jobs of a parent can not be read, a parent can not be set
    const innerJobs = getInnerJobs(['inprogress', 60, 100]);
    for (const { read, set } of [
      { read: fail, set: ok },
      { read: innerJobs, set: fail },
    ]) {
      stubPut.resolves(set);
      stubPut.onFirstCall().resolves(getNames());
      stubPut.resetHistory();
      stubGetAll.resolves(read);
      chai.expect(await JobsService.put('names1', { percentage: 5 }, _ctx)).to.deep.equal(fail);
    }

    // case: neither an inner job nor a job; the job can not be set
    stubPut.reset();
    stubPut.resolves(notFound);
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').resolves(notFound);
    chai.expect(await JobsService.put('unknown', { percentage: 5 }, _ctx)).to.deep.equal(notFound);
    stubGetOne.resolves({ status: 200, value: { id: 'job1', state: 'started' } });
    stubPut.onSecondCall().resolves(fail);
    stubPut.resetHistory();
    chai.expect(await JobsService.put('job1', { messageID: 'the groups' }, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
