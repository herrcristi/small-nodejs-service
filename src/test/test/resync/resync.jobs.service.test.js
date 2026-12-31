const sinon = require('sinon');
const chai = require('chai');

const JobsRest = require('../../../services/rest/jobs.rest.js');
const JobsConstants = require('../../../services/jobs/jobs.constants.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');

/**
 * the jobs of the calls to the target services: posted, then read until their end
 */
describe('Resync Jobs Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const jobCtx = { reqID: 'testReq', lang: 'en', tenantID: 'portal', userID: 'pa1' };
  const lockedTargetService = { id: 'school1_students', lockID: 'L1' };
  const innerJob = { id: 'J2', jobID: 'job1', targetServiceName: 'students', _ctx: jobCtx };
  const fail = { status: 500, error: { message: 'Failed' } };
  const goesOn = { status: 200, value: true };

  // the inner job of the students, at each read
  const setReads = (...states) => {
    JobsRest.getOne.reset();
    states.forEach((state, index) => {
      const value = { state, params: { count: 7 }, modifiedCount: index };
      JobsRest.getOne.onCall(index).resolves({ status: 200, value });
    });
  };
  const waitForEnd = async () => await ResyncJobsService.waitForEnd(lockedTargetService, innerJob, _ctx);

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(ResyncConstants.JobPoll, 'Interval').value(1);
    sinon.stub(ResyncConstants.JobPoll, 'MaxInterval').value(2);
    const innerJobs = [{ id: 'J1' }, { id: 'J2' }];
    sinon.stub(JobsRest, 'post').resolves({ status: 201, value: { id: 'job1', innerJobs } });
    sinon.stub(JobsRest, 'getOne');
    sinon.stub(JobsRest, 'put').resolves({ status: 200, value: {} });
    sinon.stub(ResyncLocksService, 'extendLock').resolves(goesOn);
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
  }).timeout(10000);

  /**
   * the job of the resync of all the schools, on three layers: the job, its schools, the target services of each school
   */
  it('should post the job of all the schools', async () => {
    const schools = [
      { id: 'north', name: 'North', targetServicesNames: ['users', 'students'] },
      { id: 'portal', name: 'Portal', targetServicesNames: ['users'] },
    ];
    const created = [
      { id: 'J1', innerJobs: [{ id: 'J2' }, { id: 'J3' }] },
      { id: 'J4', innerJobs: [{ id: 'J5' }] },
    ];
    JobsRest.post.resolves({ status: 201, value: { id: 'job1', innerJobs: created } });

    // call
    const res = await ResyncJobsService.postAllSchools(schools, 1, 1, jobCtx);

    // check: the job
    const [users, students] = ['users', 'students'].map((name) => ({ titleID: `jobs.resync.${name}` }));
    const titleID = 'jobs.resync.school';
    const innerJobs = [
      { titleID, params: { school: 'North' }, innerJobs: [users, students] },
      { titleID, params: { school: 'Portal' }, innerJobs: [users] },
    ];
    const job = { jobType: 'resync', titleID: 'jobs.resync.all', innerJobs };
    chai.expect(JobsRest.post.args).to.deep.equal([[job, jobCtx]]);

    // check: each inner job with its school and its target service
    const getInnerJob = (id, targetServiceName) => ({ id, jobID: 'job1', targetServiceName, _ctx: jobCtx });
    const north = { schoolID: 'north', innerJobs: [getInnerJob('J2', 'users'), getInnerJob('J3', 'students')] };
    const portal = { schoolID: 'portal', innerJobs: [getInnerJob('J5', 'users')] };
    chai.expect(res).to.deep.equal({ status: 201, value: { id: 'job1', schoolsJobs: [north, portal] } });

    // a part of very many schools: the job tells which one it is
    await ResyncJobsService.postAllSchools(schools, 2, 3, jobCtx);
    const part = { messageID: 'jobs.resync.all.part', params: { part: 2, count: 3 } };
    chai.expect(JobsRest.post.lastCall.args[0]).to.deep.equal({ ...job, ...part });

    // no job
    JobsRest.post.resolves(fail);
    chai.expect(await ResyncJobsService.postAllSchools(schools, 1, 1, jobCtx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a resync of all the schools is found while its job did not end; the one of a school has another title
   */
  it('should find the resync of all the schools in progress', async () => {
    const stubJobs = sinon.stub(JobsRest, 'getAll').resolves({ status: 200, value: [{ id: 'job1' }] });
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal({ status: 200, value: true });
    const queryParams = 'titleID=jobs.resync.all&state=notstarted,started,inprogress&projection=id&limit=1';
    chai.expect(stubJobs.args).to.deep.equal([[queryParams, jobCtx]]);
    stubJobs.resolves({ status: 200, value: [] });
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal({ status: 200, value: false });
    stubJobs.resolves(fail);
    chai.expect(await ResyncJobsService.isAllSchoolsJobInProgress(jobCtx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the inner jobs of a work that is not done: failed, or a success when the school was deleted (there is nothing to
   * do)
   */
  it('should end the inner jobs of a work that is not done', async () => {
    const innerJobs = [innerJob, { ...innerJob, id: 'J3' }];
    const failed = { state: 'failed', messageID: 'jobs.resync.failed' };
    const deleted = { state: 'success', messageID: 'jobs.resync.school.deleted' };
    for (const [state, jobInfo] of [
      ['failed', failed],
      ['success', deleted],
    ]) {
      JobsRest.put.resetHistory();
      await ResyncJobsService.endAll(innerJobs, state);
      chai.expect(JobsRest.put.args).to.deep.equal([
        ['J2', jobInfo, jobCtx],
        ['J3', jobInfo, jobCtx],
      ]);
    }

    // it never throws, and the next ones are still ended
    JobsRest.put.resetHistory();
    JobsRest.put.rejects(new Error('Stopped'));
    await ResyncJobsService.endAll(innerJobs, 'failed');
    chai.expect(JobsRest.put.callCount).to.equal(2);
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
    // only the inner job is read, not the whole job
    chai
      .expect(JobsRest.getOne.firstCall.args)
      .to.deep.equal(['J2', { state: 1, params: 1, modifiedCount: 1 }, jobCtx]);
    chai.expect(ResyncLocksService.extendLock.args[3]).to.deep.equal([lockedTargetService, _ctx]);
    chai.expect(ResyncLocksService.extendLock.callCount).to.equal(4);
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
    // before the jobs service cancels the job: a cancelled resync is not done again (a minute: the reads of the job)
    chai.expect(ResyncConstants.JobPoll.InactivityTimeout).to.equal(5 * 60 * 1000);
    chai.expect(JobsConstants.InactivityTimeout).to.be.at.least(ResyncConstants.JobPoll.InactivityTimeout + 60 * 1000);

    // and after another process went on with the job of one that has stopped: its lock expires, then the timer
    const { Lock, Timer } = ResyncConstants;
    chai.expect(JobsConstants.InactivityTimeout).to.be.at.least(Lock.Time + Timer.RetryInterval + 60 * 1000);

    sinon.stub(ResyncConstants.JobPoll, 'InactivityTimeout').value(60);
    JobsRest.getOne.resolves({ status: 200, value: { state: 'inprogress', modifiedCount: 5 } });
    chai.expect((await waitForEnd()).status).to.equal(504);
    const failed = { state: 'failed', messageID: 'jobs.resync.failed' };
    chai.expect(JobsRest.put.args).to.deep.equal([['J2', failed, jobCtx]]);

    // three times longer than InactivityTimeout, with changes
    const startedAt = Date.now();
    JobsRest.getOne.callsFake(async () => {
      const state = Date.now() - startedAt > 180 ? 'success' : 'inprogress';
      return { status: 200, value: { state, modifiedCount: Date.now() } };
    });
    chai.expect(await waitForEnd()).to.deep.equal({ status: 200, value: 0 });
  }).timeout(10000);

  /**
   * another process has the school (the lock expired): it goes on with the same job, so the job does not end
   */
  it('should stop the work when another process has the school', async () => {
    setReads('inprogress', 'inprogress');
    const taken = { status: 409, error: { message: 'Taken' } };
    ResyncLocksService.extendLock.onSecondCall().resolves(taken);
    chai.expect(await waitForEnd()).to.deep.equal(taken);
    chai.expect(JobsRest.put.callCount).to.equal(0);
  }).timeout(10000);
});
