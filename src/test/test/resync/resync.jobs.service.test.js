const sinon = require('sinon');
const chai = require('chai');

const JobsRest = require('../../../services/rest/jobs.rest.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');

/**
 * the jobs of the calls to the target services: posted, then read until their end
 */
describe('Resync Jobs Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const jobCtx = { reqID: 'testReq', lang: 'en', tenantID: 'portal', userID: 'pa1' };
  const lockedSchool = { id: 'school1', lockID: 'L1' };
  const innerJob = { id: 'J2', jobID: 'job1', targetServiceName: 'students', _ctx: jobCtx };
  const fail = { status: 500, error: { message: 'Failed' } };
  const goesOn = { status: 200, value: true };

  // the inner job of the students, at each read of the job
  const setReads = (...states) => {
    JobsRest.getOne.reset();
    states.forEach((state, index) => {
      const job = { modifiedCount: index, innerJobs: [{ id: 'J1' }, { id: 'J2', state, params: { count: 7 } }] };
      JobsRest.getOne.onCall(index).resolves({ status: 200, value: job });
    });
  };
  const waitForEnd = async () => await ResyncJobsService.waitForEnd(lockedSchool, innerJob, _ctx);

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(ResyncConstants, 'PollInterval').value(1);
    sinon.stub(ResyncConstants, 'MaxPollInterval').value(2);
    const innerJobs = [{ id: 'J1' }, { id: 'J2' }];
    sinon.stub(JobsRest, 'post').resolves({ status: 201, value: { id: 'job1', innerJobs } });
    sinon.stub(JobsRest, 'getOne');
    sinon.stub(JobsRest, 'put').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'extendSchoolLock').resolves(goesOn);
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the job of a resync: in the school of who asked for it, with an inner job for each target service
   */
  it('should post the job of a resync', async () => {
    const school = { id: 'school1', name: 'North High School' };
    const res = await ResyncJobsService.post(school, ['users', 'students'], jobCtx);
    const usersJob = { id: 'J1', jobID: 'job1', targetServiceName: 'users', _ctx: jobCtx };
    chai.expect(res).to.deep.equal({ status: 201, value: { id: 'job1', innerJobs: [usersJob, innerJob] } });
    const job = {
      jobType: 'resync',
      titleID: 'jobs.resync',
      params: { school: 'North High School' },
      innerJobs: [{ titleID: 'jobs.resync.users' }, { titleID: 'jobs.resync.students' }],
    };
    chai.expect(JobsRest.post.args).to.deep.equal([[job, jobCtx]]);

    // the services that failed, again: the admins do not see it
    await ResyncJobsService.post(school, ['users', 'students'], jobCtx, { isInternal: true });
    chai.expect(JobsRest.post.lastCall.args[0]).to.deep.equal({ ...job, isInternal: true });
  }).timeout(10000);

  /**
   * the job of the resync of all the schools: one job in the Portal School, started, found while it did not end
   */
  it('should start the job of all the schools', async () => {
    JobsRest.post.resolves({ status: 201, value: { id: 'job1', innerJobs: [{ id: 'J1' }] } });
    const res = await ResyncJobsService.startAllSchoolsJob(jobCtx);
    chai.expect([res.status, res.value.id]).to.deep.equal([201, 'job1']);
    chai.expect(res.value.allSchoolsJob).to.deep.include({ id: 'J1', _ctx: jobCtx });
    const innerJobs = [{ titleID: 'jobs.resync.schools' }];
    const job = { jobType: 'resync-schools', titleID: 'jobs.resync.all', innerJobs };
    chai.expect(JobsRest.post.args).to.deep.equal([[job, jobCtx]]);
    chai.expect(JobsRest.put.args).to.deep.equal([['J1', { state: 'started' }, jobCtx]]);

    JobsRest.put.resolves(fail);
    chai.expect(await ResyncJobsService.startAllSchoolsJob(jobCtx)).to.deep.equal(fail);
    JobsRest.post.resolves(fail);
    chai.expect(await ResyncJobsService.startAllSchoolsJob(jobCtx)).to.deep.equal(fail);

    // in progress
    const stubJobs = sinon.stub(JobsRest, 'getAll').resolves({ status: 200, value: [{ id: 'job1' }] });
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal({ status: 200, value: true });
    const queryParams = 'jobType=resync-schools&state=notstarted,started,inprogress&projection=id&limit=1';
    chai.expect(stubJobs.args).to.deep.equal([[queryParams, jobCtx]]);
    stubJobs.resolves({ status: 200, value: [] });
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal({ status: 200, value: false });
    stubJobs.resolves(fail);
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the end of the job of all the schools: how many are done, or the names of the ones that failed (the first ones)
   */
  it('should finish the job of all the schools', async () => {
    const finish = async (doneCount, failedSchoolsNames) => {
      JobsRest.put.resetHistory();
      await ResyncJobsService.finishAllSchoolsJob({ id: 'J1', _ctx: jobCtx }, doneCount, failedSchoolsNames);
      const [id, { state, messageID, params }, ctx] = JobsRest.put.firstCall.args;
      chai.expect([id, ctx, JobsRest.put.callCount]).to.deep.equal(['J1', jobCtx, 1]);
      return [state, messageID, params];
    };
    chai.expect(await finish(3, [])).to.deep.equal(['success', 'jobs.resync.all.done', { count: 3 }]);
    const failed = ['failed', 'jobs.resync.all.failed'];
    const north = { count: 2, schools: 'North, South' };
    chai.expect(await finish(1, ['North', 'South'])).to.deep.equal([...failed, north]);
    const many = { count: 6, schools: 'A, B, C, D, E, ...' };
    chai.expect(await finish(0, ['A', 'B', 'C', 'D', 'E', 'F'])).to.deep.equal([...failed, many]);
  }).timeout(10000);

  /**
   * a school of the resync of all the schools: its job stays active during the work; it was cancelled: the work stops
   */
  it('should stop the work when the job of all the schools is cancelled', async () => {
    const allSchoolsJob = { id: 'J9', config: { service: JobsRest }, _ctx: jobCtx };
    const school = { id: 'school1', name: 'North' };
    const res = await ResyncJobsService.post(school, ['users'], _ctx, { isInternal: true, allSchoolsJob });
    const [schoolJob] = res.value.innerJobs;
    chai.expect(schoolJob.allSchoolsJob).to.equal(allSchoolsJob);

    setReads('inprogress', 'inprogress', 'inprogress');
    JobsRest.put.onThirdCall().resolves({ status: 410, error: { message: 'Cancelled' } });
    const r = await ResyncJobsService.waitForEnd(lockedSchool, { ...innerJob, allSchoolsJob }, _ctx);
    chai.expect(r.status).to.equal(410);
    const updates = JobsRest.put.args.map(([id, { state }]) => [id, state]);
    const active = ['J9', 'inprogress'];
    chai.expect(updates).to.deep.equal([active, active, active, ['J2', 'cancelled']]);
  }).timeout(10000);

  /**
   * the job of some failed notifications: the admins do not see it, and there is one for each target service; a job
   * that is not posted: the failure is returned
   */
  it('should post an internal job', async () => {
    JobsRest.post.resolves({ status: 201, value: { id: 'job1', innerJobs: [{ id: 'J2' }] } });
    const res = await ResyncJobsService.postInternal('students', jobCtx);
    chai.expect(res).to.deep.equal({ status: 201, value: innerJob });
    const job = {
      jobType: 'resync',
      titleID: 'jobs.resync.notifications',
      isInternal: true,
      innerJobs: [{ titleID: 'jobs.resync.students' }],
    };
    chai.expect(JobsRest.post.args).to.deep.equal([[job, jobCtx]]);

    JobsRest.post.resolves(fail);
    chai.expect(await ResyncJobsService.postInternal('students', jobCtx)).to.deep.equal(fail);
    JobsRest.post.rejects(new Error('Stopped'));
    chai.expect((await ResyncJobsService.postInternal('students', jobCtx)).status).to.equal(500);
  }).timeout(10000);

  /**
   * the job is read until the target service ends it; the school stays locked at each read
   */
  it('should wait for the end of the work', async () => {
    setReads('notstarted', 'inprogress', 'inprogress', 'success');
    chai.expect(await waitForEnd()).to.deep.equal({ status: 200, value: 7 });
    chai.expect(JobsRest.getOne.callCount).to.equal(4);
    const [jobID, projection, ctx] = JobsRest.getOne.firstCall.args;
    chai.expect([jobID, projection.innerJobs, ctx]).to.deep.equal(['job1', 1, jobCtx]);
    chai.expect(ResyncSchoolsService.extendSchoolLock.args[3]).to.deep.equal([lockedSchool, _ctx]);
    chai.expect(ResyncSchoolsService.extendSchoolLock.callCount).to.equal(4);
    chai.expect(JobsRest.put.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the work failed: 500; its job was cancelled: 410
   */
  it('should tell how the work ended', async () => {
    setReads('failed');
    chai.expect((await waitForEnd()).status).to.equal(500);
    setReads('inprogress', 'cancelled');
    chai.expect((await waitForEnd()).status).to.equal(410);

    // the job was deleted, with its school
    const notFound = { status: 404, error: { message: 'Not found' } };
    JobsRest.getOne.reset();
    JobsRest.getOne.resolves(notFound);
    chai.expect(await waitForEnd()).to.deep.equal(notFound);
    chai.expect(JobsRest.put.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the jobs service does not answer for a while: the work goes on, the job is read again
   */
  it('should read the job again after a failure', async () => {
    setReads('inprogress', 'inprogress', 'inprogress', 'success');
    JobsRest.getOne.onCall(1).resolves(fail);
    JobsRest.getOne.onCall(2).rejects(new Error('Stopped'));
    chai.expect(await waitForEnd()).to.deep.equal({ status: 200, value: 7 });
  }).timeout(10000);

  /**
   * the students service has stopped, or hangs: after InactivityTimeout without a change of the job it is failed; the
   * changes of the job keep it alive, however long the work is
   */
  it('should give up a work without activity', async () => {
    sinon.stub(ResyncConstants, 'InactivityTimeout').value(60);
    const job = { modifiedCount: 5, innerJobs: [{ id: 'J2', state: 'inprogress' }] };
    JobsRest.getOne.resolves({ status: 200, value: job });
    chai.expect((await waitForEnd()).status).to.equal(504);
    const failed = { state: 'failed', messageID: 'jobs.resync.failed', params: {} };
    chai.expect(JobsRest.put.args).to.deep.equal([['J2', failed, jobCtx]]);

    // three times longer than InactivityTimeout, with changes
    const startedAt = Date.now();
    JobsRest.getOne.callsFake(async () => {
      const state = Date.now() - startedAt > 180 ? 'success' : 'inprogress';
      return { status: 200, value: { modifiedCount: Date.now(), innerJobs: [{ id: 'J2', state }] } };
    });
    chai.expect(await waitForEnd()).to.deep.equal({ status: 200, value: 0 });
  }).timeout(10000);

  /**
   * another process has the school (the lock expired): the work of the students is cancelled
   */
  it('should stop the work when another process has the school', async () => {
    setReads('inprogress', 'inprogress');
    ResyncSchoolsService.extendSchoolLock.onSecondCall().resolves({ status: 409, error: { message: 'Taken' } });
    chai.expect((await waitForEnd()).status).to.equal(410);
    chai.expect(JobsRest.put.args.map(([id, { state }]) => [id, state])).to.deep.equal([['J2', 'cancelled']]);

    // the job can not be ended: only logged
    ResyncSchoolsService.extendSchoolLock.resolves({ status: 409, error: { message: 'Taken' } });
    JobsRest.put.rejects(new Error('Stopped'));
    chai.expect((await waitForEnd()).status).to.equal(410);
  }).timeout(10000);
});
