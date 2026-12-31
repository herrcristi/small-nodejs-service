const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const JobsUtils = require('../../../core/utils/base-service.jobs.utils.js');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');

const JobsConstants = require('../../../services/jobs/jobs.constants.js');
const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Jobs Functional', function () {
  const _ctx = { reqID: 'Test-Jobs', tenantID: TestConstants.Schools[0].id, lang: 'en' };

  // a job in two parts, the second one in two parts too
  const resync = {
    jobType: 'resync',
    titleID: 'resync',
    innerJobs: [
      { titleID: 'students', parentQuota: 40 },
      { titleID: 'groups', parentQuota: 60, innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] },
    ],
  };

  /**
   * the states and the percentages of a job and of all its inner jobs, by title
   * { resync: ['inprogress', 18], students: ['started', 0], ... }
   */
  const getProgress = async (jobID) => {
    const r = await JobsRest.getOne(jobID, null, _ctx);
    const progress = {};
    const add = (job) => {
      progress[job.titleID] = [job.state, job.percentage];
      (job.innerJobs || []).forEach(add);
    };
    add(r.value);
    return progress;
  };

  /**
   * make the last activity of a job older
   */
  const setLastActivity = async (jobID, minutesAgo) => {
    const lastModifiedTimestamp = new Date(Date.now() - minutesAgo * 60 * 1000).toISOString();
    const collection = await JobsDatabase.collection(_ctx);
    await collection.updateOne({ id: jobID }, { $set: { lastModifiedTimestamp } });
  };

  before(async function () {});

  beforeEach(async function () {
    // the caller is an admin of the school
    const schools = [{ id: _ctx.tenantID, roles: ['admin'] }];
    const user = { userID: 'user.id', username: 'user.email', tenantVerified: true, schools };
    sinon.stub(UsersAuthRest, 'validate').resolves({ status: 200, value: user });
    await TestsUtils.initDatabase(_ctx);
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * the Jobs page reads again only its jobs in progress, by their ids: the other jobs are not in the answer
   */
  it('should read only some jobs by their ids', async () => {
    const ids = [];
    for (const titleID of ['first', 'second', 'third']) {
      const rJob = await JobsRest.post({ ...resync, titleID }, _ctx);
      ids.push(rJob.value.id);
    }
    const [firstID, , thirdID] = ids;
    const { value: third } = await JobsRest.getOne(thirdID, null, _ctx);
    await JobsRest.put(third.innerJobs[0].id, { percentage: 50 }, _ctx);

    // call
    const res = await supertest(TestConstants.WebServer)
      .get(`${JobsConstants.ApiPath}?id=${firstID},${thirdID}&limit=2&projection=id,state,percentage`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.data).to.have.deep.members([
      { id: firstID, state: 'notstarted', percentage: 0 },
      { id: thirdID, state: 'inprogress', percentage: 20 },
    ]);
  }).timeout(10000);

  /**
   * a job from its start to its success: each inner job adds its part, nothing goes back
   */
  it('should follow a job to its success', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    chai.expect(rJob.status).to.equal(201);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    const [names, members] = groups.innerJobs;
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['notstarted', 0],
      students: ['notstarted', 0],
      groups: ['notstarted', 0],
      names: ['notstarted', 0],
      members: ['notstarted', 0],
    });

    // students is started: the job is in progress
    await JobsRest.put(students.id, { state: 'started' }, _ctx);
    // names at 60: 30 of groups, 18 of the job
    await JobsRest.put(names.id, { percentage: 60 }, _ctx);
    const progress = {
      resync: ['inprogress', 18],
      students: ['started', 0],
      groups: ['inprogress', 30],
      names: ['inprogress', 60],
      members: ['notstarted', 0],
    };
    chai.expect(await getProgress(jobID)).to.deep.equal(progress);

    // a smaller percentage, the same one, an earlier state: nothing changes, but each one is an activity of the job
    const rBefore = await JobsRest.getOne(jobID, { modifiedCount: 1 }, _ctx);
    for (const objInfo of [{ percentage: 50 }, { percentage: 60 }, { state: 'started' }]) {
      const r = await JobsRest.put(names.id, objInfo, _ctx);
      chai.expect(r.value).to.deep.equal({ id: names.id, jobID, state: 'inprogress', percentage: 60 });
    }
    chai.expect(await getProgress(jobID)).to.deep.equal(progress);
    const rAfter = await JobsRest.getOne(jobID, { modifiedCount: 1 }, _ctx);
    chai.expect(rAfter.value.modifiedCount).to.equal(rBefore.value.modifiedCount + 3);

    // groups follows its inner jobs, its progress can not be set
    const rGroups = await JobsRest.put(groups.id, { percentage: 90 }, _ctx);
    chai.expect(rGroups.status).to.equal(400);

    // names, then members end: groups ends; students ends: the job ends
    await JobsRest.put(names.id, { state: 'success' }, _ctx);
    chai.expect((await getProgress(jobID)).groups).to.deep.equal(['inprogress', 50]);
    await JobsRest.put(members.id, { state: 'success' }, _ctx);
    chai.expect((await getProgress(jobID)).groups).to.deep.equal(['success', 100]);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 60]);
    await JobsRest.put(students.id, { state: 'success' }, _ctx);
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['success', 100],
      students: ['success', 100],
      groups: ['success', 100],
      names: ['success', 100],
      members: ['success', 100],
    });

    // it ended: a progress that comes later changes nothing (it does not tell a cancel), another end is refused
    for (const percentage of [100, 60]) {
      const rLate = await JobsRest.put(names.id, { percentage }, _ctx);
      chai.expect(rLate.status).to.equal(200);
      chai.expect(rLate.value).to.deep.equal({ id: names.id, jobID, state: 'success', percentage: 100 });
    }
    chai.expect((await JobsRest.put(names.id, { state: 'failed' }, _ctx)).status).to.equal(409);
    chai.expect((await JobsRest.put(jobID, { state: 'cancelled' }, _ctx)).status).to.equal(409);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['success', 100]);
  }).timeout(10000);

  /**
   * the state of a job from the ones of its inner jobs, once all of them ended: one failed: failed (stronger than
   * cancelled); one cancelled: cancelled
   */
  it('should take the state of a job from its inner jobs', async () => {
    const cases = [
      { states: ['success', 'success'], state: 'success' },
      { states: ['success', 'cancelled'], state: 'cancelled' },
      { states: ['failed', 'success'], state: 'failed' },
      { states: ['failed', 'cancelled'], state: 'failed' },
      { states: ['cancelled', 'failed'], state: 'failed' },
    ];
    for (const { states, state } of cases) {
      const rJob = await JobsRest.post(
        { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }, { titleID: 'groups' }] },
        _ctx
      );
      const jobID = rJob.value.id;
      const [students, groups] = rJob.value.innerJobs;

      // the first one ended: the job goes on
      await JobsRest.put(students.id, { state: states[0], percentage: 50 }, _ctx);
      chai.expect((await getProgress(jobID)).resync[0], states).to.equal('inprogress');

      // both
      await JobsRest.put(groups.id, { state: states[1], percentage: 50 }, _ctx);
      chai.expect((await getProgress(jobID)).resync[0], states).to.equal(state);
    }
  }).timeout(10000);

  /**
   * a job of 40 inner jobs updated at the same time: the job has every part, and the last ones that end at the same
   * time end the job
   */
  it('should follow inner jobs updated at the same time', async () => {
    const innerJobs = Array.from({ length: 40 }, (value, index) => ({ titleID: `part ${index}` }));
    const rJob = await JobsRest.post({ jobType: 'resync', titleID: 'resync', innerJobs }, _ctx);
    const jobID = rJob.value.id;

    // each one goes to 50, twice (the second time nothing changes)
    const updates = [...rJob.value.innerJobs, ...rJob.value.innerJobs].map((innerJob) =>
      JobsRest.put(innerJob.id, { percentage: 50 }, _ctx)
    );
    await Promise.all(updates);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 50]);

    // all of them end together
    const ends = rJob.value.innerJobs.map((innerJob) => JobsRest.put(innerJob.id, { state: 'success' }, _ctx));
    const results = await Promise.all(ends);
    results.forEach((r) => chai.expect(r.status).to.equal(200));
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['success', 100]);
  }).timeout(20000);

  /**
   * several callers of the same inner jobs at the same time, in any order: each inner job keeps its greatest percentage,
   * and its parents are exactly the average of their inner jobs
   */
  it('should follow several callers of the same inner jobs', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    const [names, members] = groups.innerJobs;

    // 5 callers, each one with other percentages: at most 50 for students, 80 for names, 20 for members
    const calls = [];
    for (const part of [0.4, 1, 0.2, 0.8, 0.6]) {
      calls.push(JobsRest.put(students.id, { percentage: 50 * part }, _ctx));
      calls.push(JobsRest.put(names.id, { percentage: 80 * part }, _ctx));
      calls.push(JobsRest.put(members.id, { percentage: 20 * part }, _ctx));
    }
    const results = await Promise.all(calls);
    results.forEach((r) => chai.expect(r.status).to.equal(200));
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['inprogress', 50], // 50 * 40% + 50 * 60%
      students: ['inprogress', 50],
      groups: ['inprogress', 50], // (80 + 20) / 2
      names: ['inprogress', 80],
      members: ['inprogress', 20],
    });
  }).timeout(20000);

  /**
   * the process stopped after an inner job was set and before its parents were: the next change repairs them, also the
   * same progress sent again, or the one of another inner job
   */
  it('should repair the parents that missed a change', async () => {
    const collection = await JobsDatabase.innerJobsCollection(_ctx);
    for (const next of ['names', 'members']) {
      const rJob = await JobsRest.post(resync, _ctx);
      const jobID = rJob.value.id;
      const [names, members] = rJob.value.innerJobs[1].innerJobs;

      // names is at 60, its parents do not know it
      await collection.updateOne({ id: names.id }, { $set: { state: 'inprogress', percentage: 60 } });
      chai.expect((await getProgress(jobID)).resync, next).to.deep.equal(['notstarted', 0]);

      // the next change
      const innerJob = next === 'names' ? names : members;
      await JobsRest.put(innerJob.id, { percentage: next === 'names' ? 60 : 0 }, _ctx);
      const progress = await getProgress(jobID);
      chai.expect(progress.groups, next).to.deep.equal(['inprogress', 30]);
      chai.expect(progress.resync, next).to.deep.equal(['inprogress', 18]);
    }
  }).timeout(10000);

  /**
   * a job without activity for 10 minutes is cancelled, with everything in it that did not end; its caller then gets
   * 410; a job that has not started waits for its turn, for a day
   */
  it('should cancel a job without activity', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    const [names, members] = groups.innerJobs;
    await JobsRest.put(students.id, { state: 'success' }, _ctx);
    await JobsRest.put(names.id, { percentage: 20 }, _ctx);

    // 9 minutes: it goes on
    await setLastActivity(jobID, 9);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 46]);

    // 11 minutes
    await setLastActivity(jobID, 11);
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['cancelled', 46],
      students: ['success', 100],
      groups: ['cancelled', 10],
      names: ['cancelled', 20],
      members: ['cancelled', 0],
    });
    const rLate = await JobsRest.put(members.id, { percentage: 10 }, _ctx);
    chai.expect(rLate.status).to.equal(410);

    // the list cancels them too, also with a filter on the state
    const rOther = await JobsRest.post(resync, _ctx);
    await setLastActivity(rOther.value.id, 23 * 60);
    const rWaiting = await JobsRest.getAll('state=notstarted&projection=state', _ctx);
    chai.expect(rWaiting.value).to.deep.equal([{ state: 'notstarted' }]);
    await setLastActivity(rOther.value.id, 25 * 60);
    const rRunning = await JobsRest.getAll('state=notstarted', _ctx);
    chai.expect(rRunning.value).to.deep.equal([]);
    const rCancelled = await JobsRest.getAll('state=cancelled&projection=state', _ctx);
    chai.expect(rCancelled.value).to.deep.equal([{ state: 'cancelled' }, { state: 'cancelled' }]);
  }).timeout(10000);

  /**
   * a job that was ended only in part (its process stopped before the job itself was set) ends at the next look
   * after the timeout, with the state of its inner jobs
   */
  it('should end a job whose inner jobs all ended', async () => {
    const rJob = await JobsRest.post(
      { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] },
      _ctx
    );
    const jobID = rJob.value.id;
    const collection = await JobsDatabase.innerJobsCollection(_ctx);
    await collection.updateMany({ jobID }, { $set: { state: 'success', percentage: 100 } });

    // the caller sends its last update again: the job ends
    const r = await JobsRest.put(rJob.value.innerJobs[0].id, { state: 'success' }, _ctx);
    chai.expect(r.status).to.equal(200);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['success', 100]);

    // the caller has stopped: the timeout ends it, as a success
    const rOther = await JobsRest.post(
      { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] },
      _ctx
    );
    await collection.updateMany({ jobID: rOther.value.id }, { $set: { state: 'success', percentage: 100 } });
    await setLastActivity(rOther.value.id, 25 * 60);
    chai.expect((await getProgress(rOther.value.id)).resync).to.deep.equal(['success', 100]);
  }).timeout(10000);

  /**
   * a job is ended by its caller: what ended before stays, a failure before makes it failed
   */
  it('should end a job before its inner jobs', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    await JobsRest.put(groups.innerJobs[0].id, { state: 'failed', percentage: 40 }, _ctx);
    await JobsRest.put(students.id, { percentage: 10 }, _ctx);

    // cancelled, but names failed before
    const r = await JobsRest.put(jobID, { state: 'cancelled' }, _ctx);
    chai.expect(r).to.deep.equal({ status: 200, value: { id: jobID, jobID, state: 'failed', percentage: 16 } });
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['failed', 16],
      students: ['cancelled', 10],
      groups: ['failed', 20],
      names: ['failed', 40],
      members: ['cancelled', 0],
    });

    // a job that does not exist
    chai.expect((await JobsRest.put('unknown', { state: 'failed' }, _ctx)).status).to.equal(404);
    chai.expect((await JobsRest.put('unknown', { percentage: 1 }, _ctx)).status).to.equal(404);
  }).timeout(10000);

  /**
   * the texts of a job and of its inner jobs, translated with their params; a change of one field leaves the others, also
   * over patch
   */
  it('should change the title and the message', async () => {
    const params = { school: 'North High School' };
    const students = { titleID: 'students', messageID: 'not started for {school}', params };
    const rJob = await JobsRest.post({ ...resync, titleID: 'Fix {school}', params, innerJobs: [students] }, _ctx);
    const jobID = rJob.value.id;
    const innerJobID = rJob.value.innerJobs[0].id;
    chai.expect(rJob.value._lang_en).to.deep.equal({ state: 'Not started', title: 'Fix North High School' });
    chai.expect(rJob.value.innerJobs[0]._lang_en.message).to.equal('not started for North High School');

    // only the message of the job: it does not start
    const message = { messageID: '{done} of {total}', params: { done: 10, total: 40 } };
    const rMessage = await JobsRest.patch(jobID, { set: message }, _ctx);
    chai.expect(rMessage.value).to.deep.equal({ id: jobID, jobID, state: 'notstarted', percentage: 0 });

    // the message, the state and the percentage of the inner job together
    await JobsRest.patch(innerJobID, { set: { ...message, state: 'inprogress', percentage: 25 } }, _ctx);
    const rGetOne = await JobsRest.getOne(jobID, null, _ctx);
    const job = rGetOne.value;
    chai.expect(job).to.deep.include({ jobType: 'resync', titleID: 'Fix {school}', params: message.params });
    chai.expect(job).to.include({ state: 'inprogress', percentage: 25 });
    const title = 'Fix North High School';
    chai.expect(job._lang_en).to.deep.equal({ state: 'In progress', title, message: '10 of 40' });
    chai.expect(job._lang_ro.state).to.equal('În desfășurare');
    chai.expect(job.innerJobs[0]._lang_en).to.deep.equal({
      state: 'In progress',
      title: 'students',
      message: '10 of 40',
    });

    // the list is searched by the texts shown
    const rFound = await JobsRest.getAll('_lang_en.title=/north/i&projection=id', _ctx);
    chai.expect(rFound.value).to.deep.equal([{ id: jobID }]);
  }).timeout(10000);

  /**
   * a caller does its work in steps and updates its inner job before each one; an admin cancels the job in the UI: the
   * caller gets 410 for its next update and stops (jobs.rest.js: how a caller works)
   */
  it('should stop the caller of a job that is cancelled', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students] = rJob.value.innerJobs;
    const cancel = async (method, body) => {
      return await supertest(TestConstants.WebServer)
        [method](`${JobsConstants.ApiPath}/${jobID}/state`)
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer)
        .send(body);
    };

    // the caller: 10 steps; the admin cancels during the 4th one
    const steps = [];
    const doWork = async () => {
      for (let step = 0; step < 10; step++) {
        const r = await JobsRest.put(students.id, { percentage: step * 10 }, _ctx);
        if (r.status === 410) {
          return 'stopped';
        }
        steps.push(step);
        if (step === 3) {
          const resCancel = await cancel('put', { state: 'cancelled' });
          chai.expect(resCancel.status).to.equal(200);
          chai.expect(resCancel.body).to.deep.equal({ id: jobID, jobID, state: 'cancelled', percentage: 12 });
        }
      }
      return 'done';
    };

    // check: no step after the cancel, everything that did not end is cancelled
    chai.expect(await doWork()).to.equal('stopped');
    chai.expect(steps).to.deep.equal([0, 1, 2, 3]);
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['cancelled', 12],
      students: ['cancelled', 30],
      groups: ['cancelled', 0],
      names: ['cancelled', 0],
      members: ['cancelled', 0],
    });

    // cancelled again (another admin): accepted, one event tells who did it
    const resAgain = await cancel('patch', { set: { state: 'cancelled' } });
    chai.expect(resAgain.status).to.equal(200);
    const rEvents = await EventsRest.getAll('messageID=jobs.cancel', _ctx);
    chai
      .expect(rEvents.value.map((event) => event._lang_en.message))
      .to.deep.equal([`Job 'resync' was cancelled by 'user.email'`]);

    // an admin only cancels: no other change
    const resProgress = await cancel('put', { state: 'success' });
    chai.expect(resProgress.status).to.equal(400);
  }).timeout(10000);

  /**
   * a work that a service does for another one (JobsUtils): the job follows it to its end; when the job has ended before
   * (an admin cancelled it, or the service that waits does not wait anymore) the work stops
   */
  it('should follow a work done for another service', async () => {
    sinon.stub(JobsUtils.Constants, 'UpdateInterval').value(0); // the job is updated after every step
    const config = { service: JobsRest, messages: { success: '{count} students were changed', failed: 'It failed' } };
    const jobInfo = { jobType: 'resync', titleID: 'students', isInternal: true, innerJobs: [{ titleID: 'students' }] };

    // the service that asks: a new job
    const postJob = async () => {
      const r = await JobsRest.post(jobInfo, _ctx);
      return { id: r.value.innerJobs[0].id, jobID: r.value.id };
    };
    const getJob = async (jobID) => {
      const r = await JobsRest.getOne(jobID, null, _ctx);
      const { state, percentage, innerJobs } = r.value;
      return [state, percentage, innerJobs[0]._lang_en.message];
    };

    // the service that does the work, 4 steps; its own request has no school
    const doWork = async (id, onStep) => {
      const r = await JobsUtils.startJob(config, { id, tenantID: _ctx.tenantID }, { ..._ctx, tenantID: null });
      chai.expect(r.status).to.equal(200);
      const job = r.value;

      let result = { status: 200, value: 4 };
      const steps = [];
      for (const step of [1, 2, 3, 4]) {
        steps.push(step);
        await onStep(step);
        const rJob = await JobsUtils.updateJob(job, step * 25);
        if (rJob.error) {
          result = rJob;
          break;
        }
      }
      await JobsUtils.finishJob(job, result);
      return steps;
    };

    // case: done; before its end it has 99 percents at most
    const done = await postJob();
    const percentages = [];
    const steps = await doWork(done.id, async () => {
      const [, percentage] = await getJob(done.jobID);
      percentages.push(percentage);
    });
    chai.expect(steps).to.deep.equal([1, 2, 3, 4]);
    chai.expect(percentages).to.deep.equal([0, 25, 50, 75]);
    chai.expect(await getJob(done.jobID)).to.deep.equal(['success', 100, '4 students were changed']);

    // case: the job is cancelled, or the service that waits ends it as failed, during the second step
    for (const state of ['cancelled', 'failed']) {
      const ended = await postJob();
      const endedSteps = await doWork(ended.id, async (step) => {
        if (step === 2) {
          await JobsRest.put(ended.jobID, { state }, _ctx);
        }
      });
      chai.expect(endedSteps, state).to.deep.equal([1, 2]);
      const [endState, percentage] = await getJob(ended.jobID);
      chai.expect([endState, percentage]).to.deep.equal([state, 25]);

      // the call arrives too late: the work is not started
      const rLate = await JobsUtils.startJob(config, { id: ended.id, tenantID: _ctx.tenantID }, _ctx);
      chai.expect(rLate.status).to.equal(state === 'cancelled' ? 410 : 409);
    }
  }).timeout(10000);

  /**
   * an internal job is not in the lists of the jobs, nor in their count; the services read it by its id
   */
  it('should not list the internal jobs', async () => {
    const rInternal = await JobsRest.post({ ...resync, isInternal: true }, _ctx);
    const rShown = await JobsRest.post(resync, _ctx);
    chai.expect([rInternal.status, rShown.status]).to.deep.equal([201, 201]);

    const res = await supertest(TestConstants.WebServer)
      .get(`${JobsConstants.ApiPath}?jobType=resync`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.data.map((job) => job.id)).to.deep.equal([rShown.value.id]);
    chai.expect(res.body.meta.count).to.equal(1);

    const rJobs = await JobsRest.getAll('', _ctx);
    chai.expect(rJobs.value.map((job) => job.id)).to.deep.equal([rShown.value.id]);

    const rOne = await JobsRest.getOne(rInternal.value.id, null, _ctx);
    chai.expect([rOne.status, rOne.value.innerJobs.length]).to.deep.equal([200, 2]);
  }).timeout(10000);

  /**
   * the public routes: an admin reads the jobs of its school, the newest first, and one with its inner jobs
   */
  it('should read the jobs over the public routes', async () => {
    const rFirst = await JobsRest.post({ ...resync, titleID: 'first', innerJobs: [{ titleID: 'students' }] }, _ctx);
    const rSecond = await JobsRest.post({ ...resync, titleID: 'second', innerJobs: [{ titleID: 'students' }] }, _ctx);
    const collection = await JobsDatabase.collection(_ctx);
    const older = { createdTimestamp: '2026-01-01T00:00:00.000Z' };
    await collection.updateOne({ id: rFirst.value.id }, { $set: older });

    // the list, without the inner jobs
    const resList = await supertest(TestConstants.WebServer)
      .get(`${JobsConstants.ApiPath}?limit=10`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    chai.expect(resList.status).to.equal(200);
    chai.expect(resList.body.data.map((job) => job.titleID)).to.deep.equal(['second', 'first']);
    chai.expect(resList.body.meta.count).to.equal(2);
    chai.expect(resList.body.data[0]).to.not.have.any.keys('expiresAt', 'innerJobs', '_id');

    // one, the same as the answer of its creation
    const resOne = await supertest(TestConstants.WebServer)
      .get(`${JobsConstants.ApiPath}/${rSecond.value.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    chai.expect(resOne.status).to.equal(200);
    chai.expect(resOne.body).to.deep.equal(rSecond.value);

    // the jobs of a school are only its own
    const other = { ..._ctx, tenantID: TestConstants.Schools[1].id };
    chai.expect((await JobsRest.getOne(rSecond.value.id, null, other)).status).to.equal(404);
    chai.expect((await JobsRest.getAll('', other)).value).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a school that is deleted loses its jobs
   */
  it('should drop the jobs of a deleted school', async () => {
    await JobsRest.post(resync, _ctx);

    // call
    const removed = [{ id: _ctx.tenantID }];
    const r = await JobsRest.notification({ serviceName: SchoolsRest.Constants.ServiceName, removed }, _ctx);

    // check
    chai.expect(r).to.deep.equal({ status: 200, value: true });
    chai.expect(await (await JobsDatabase.collection(_ctx)).countDocuments()).to.equal(0);
    chai.expect(await (await JobsDatabase.innerJobsCollection(_ctx)).countDocuments()).to.equal(0);
  }).timeout(10000);
});
