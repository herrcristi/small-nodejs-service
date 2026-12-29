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
    sinon.stub(ResyncSchoolsService, 'extendLock').resolves(goesOn);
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

    // the services that failed, again: the admins do not see it, and the next try replaces it
    sinon.useFakeTimers({ now: new Date('2026-12-30T10:30:00.000Z'), toFake: ['Date'] });
    await ResyncJobsService.post(school, ['users', 'students'], jobCtx, { isRetry: true });
    const id = 'resync-all-2026-12-30T09:00:00.000Z';
    chai.expect(JobsRest.post.lastCall.args[0]).to.deep.equal({ ...job, isInternal: true, id });
  }).timeout(10000);

  /**
   * the job of some failed notifications: the admins do not see it, and there is one for each target service; a job that
   * is not posted: the failure is returned
   */
  it('should post an internal job', async () => {
    sinon.useFakeTimers({ now: new Date('2026-12-30T10:30:00.000Z'), toFake: ['Date'] });
    JobsRest.post.resolves({ status: 201, value: { id: 'job1', innerJobs: [{ id: 'J2' }] } });
    const res = await ResyncJobsService.postInternal('students', jobCtx);
    chai.expect(res).to.deep.equal({ status: 201, value: innerJob });
    const job = {
      jobType: 'resync',
      titleID: 'jobs.resync.notifications',
      isInternal: true,
      id: 'resync-students-2026-12-30T09:00:00.000Z',
      innerJobs: [{ titleID: 'jobs.resync.students' }],
    };
    chai.expect(JobsRest.post.args).to.deep.equal([[job, jobCtx]]);

    JobsRest.post.resolves(fail);
    chai.expect(await ResyncJobsService.postInternal('students', jobCtx)).to.deep.equal(fail);
    JobsRest.post.rejects(new Error('Stopped'));
    chai.expect((await ResyncJobsService.postInternal('students', jobCtx)).status).to.equal(500);
  }).timeout(10000);

  /**
   * the tries of the same 3 hours have the same job, the later ones a new one
   */
  it('should use a new job after 3 hours', async () => {
    const clock = sinon.useFakeTimers({ now: new Date('2026-12-30T09:00:00.000Z'), toFake: ['Date'] });
    const hour = 60 * 60 * 1000;
    for (const delay of [0, hour, 2 * hour - 1, 1]) {
      clock.tick(delay); // 09:00, 10:00, 11:59, 12:00
      await ResyncJobsService.postInternal('students', jobCtx);
    }
    const ids = JobsRest.post.args.map(([job]) => job.id);
    const [first, last] = ['09', '12'].map((time) => `resync-students-2026-12-30T${time}:00:00.000Z`);
    chai.expect(ids).to.deep.equal([first, first, first, last]);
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
    chai.expect(ResyncSchoolsService.extendLock.args[3]).to.deep.equal([lockedSchool, _ctx]);
    chai.expect(ResyncSchoolsService.extendLock.callCount).to.equal(4);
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
   * the job of an older try is read (the database is late): it does not tell how this one ended
   */
  it('should not take the end of another try', async () => {
    setReads('inprogress', 'inprogress', 'success');
    const olderJob = { modifiedCount: 9, innerJobs: [{ id: 'older', state: 'failed' }] };
    JobsRest.getOne.onCall(0).resolves({ status: 200, value: olderJob });
    chai.expect(await waitForEnd()).to.deep.equal({ status: 200, value: 7 });
    chai.expect(JobsRest.getOne.callCount).to.equal(3);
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
    ResyncSchoolsService.extendLock.onSecondCall().resolves({ status: 409, error: { message: 'Taken' } });
    chai.expect((await waitForEnd()).status).to.equal(410);
    chai.expect(JobsRest.put.args.map(([id, { state }]) => [id, state])).to.deep.equal([['J2', 'cancelled']]);

    // the job can not be ended: only logged
    ResyncSchoolsService.extendLock.resolves({ status: 409, error: { message: 'Taken' } });
    JobsRest.put.rejects(new Error('Stopped'));
    chai.expect((await waitForEnd()).status).to.equal(410);
  }).timeout(10000);
});
