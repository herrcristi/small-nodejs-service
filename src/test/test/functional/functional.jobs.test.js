const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');

const JobsConstants = require('../../../services/jobs/jobs.constants.js');
const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Jobs Functional', function () {
  const _ctx = { reqID: 'Test-Jobs', tenantID: TestConstants.Schools[0].id, lang: 'en' };

  // a job in two parts, the second one in two parts too
  const resync = {
    name: 'resync',
    innerJobs: [
      { name: 'students', quota: 40 },
      { name: 'groups', quota: 60, innerJobs: [{ name: 'names' }, { name: 'members' }] },
    ],
  };

  /**
   * the states and the percentages of a job and of all its inner jobs, by name
   * { resync: ['inprogress', 18], students: ['started', 0], ... }
   */
  const getProgress = async (jobID) => {
    const r = await JobsRest.getOne(jobID, null, _ctx);
    const progress = {};
    const add = (job) => {
      progress[job.name] = [job.state, job.percentage];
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
    await JobsRest.putProgress(students.id, { state: 'started' }, _ctx);
    // names at 60: 30 of groups, 18 of the job
    await JobsRest.putProgress(names.id, { percentage: 60 }, _ctx);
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
      const r = await JobsRest.putProgress(names.id, objInfo, _ctx);
      chai.expect(r.value).to.deep.equal({ id: names.id, jobID, state: 'inprogress', percentage: 60 });
    }
    chai.expect(await getProgress(jobID)).to.deep.equal(progress);
    const rAfter = await JobsRest.getOne(jobID, { modifiedCount: 1 }, _ctx);
    chai.expect(rAfter.value.modifiedCount).to.equal(rBefore.value.modifiedCount + 3);

    // groups follows its inner jobs, its progress can not be set
    const rGroups = await JobsRest.putProgress(groups.id, { percentage: 90 }, _ctx);
    chai.expect(rGroups.status).to.equal(400);

    // names, then members end: groups ends; students ends: the job ends
    await JobsRest.putProgress(names.id, { state: 'success' }, _ctx);
    chai.expect((await getProgress(jobID)).groups).to.deep.equal(['inprogress', 50]);
    await JobsRest.putProgress(members.id, { state: 'success' }, _ctx);
    chai.expect((await getProgress(jobID)).groups).to.deep.equal(['success', 100]);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 60]);
    await JobsRest.putProgress(students.id, { state: 'success' }, _ctx);
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['success', 100],
      students: ['success', 100],
      groups: ['success', 100],
      names: ['success', 100],
      members: ['success', 100],
    });

    // it ended: nothing changes it anymore
    chai.expect((await JobsRest.putProgress(names.id, { state: 'failed' }, _ctx)).status).to.equal(409);
    chai.expect((await JobsRest.putState(jobID, { state: 'cancelled' }, _ctx)).status).to.equal(409);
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
      const rJob = await JobsRest.post({ name: 'resync', innerJobs: [{ name: 'students' }, { name: 'groups' }] }, _ctx);
      const jobID = rJob.value.id;
      const [students, groups] = rJob.value.innerJobs;

      // the first one ended: the job goes on
      await JobsRest.putProgress(students.id, { state: states[0], percentage: 50 }, _ctx);
      chai.expect((await getProgress(jobID)).resync[0], states).to.equal('inprogress');

      // both
      await JobsRest.putProgress(groups.id, { state: states[1], percentage: 50 }, _ctx);
      chai.expect((await getProgress(jobID)).resync[0], states).to.equal(state);
    }
  }).timeout(10000);

  /**
   * a job of 40 inner jobs updated at the same time: every part is added once, and the last ones that end at the same
   * time end the job
   */
  it('should follow inner jobs updated at the same time', async () => {
    const innerJobs = Array.from({ length: 40 }, (value, index) => ({ name: `part ${index}` }));
    const rJob = await JobsRest.post({ name: 'resync', innerJobs }, _ctx);
    const jobID = rJob.value.id;

    // each one goes to 50, twice (the second time nothing is added)
    const updates = [...rJob.value.innerJobs, ...rJob.value.innerJobs].map((innerJob) =>
      JobsRest.putProgress(innerJob.id, { percentage: 50 }, _ctx)
    );
    await Promise.all(updates);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 50]);

    // all of them end together
    const ends = rJob.value.innerJobs.map((innerJob) => JobsRest.putProgress(innerJob.id, { state: 'success' }, _ctx));
    const results = await Promise.all(ends);
    results.forEach((r) => chai.expect(r.status).to.equal(200));
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['success', 100]);
  }).timeout(20000);

  /**
   * a job without activity for 5 minutes is cancelled, with everything in it that did not end; its caller then gets 409
   */
  it('should cancel a job without activity', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    const [names, members] = groups.innerJobs;
    await JobsRest.putProgress(students.id, { state: 'success' }, _ctx);
    await JobsRest.putProgress(names.id, { percentage: 20 }, _ctx);

    // 4 minutes: it goes on
    await setLastActivity(jobID, 4);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['inprogress', 46]);

    // 6 minutes
    await setLastActivity(jobID, 6);
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['cancelled', 46],
      students: ['success', 100],
      groups: ['cancelled', 10],
      names: ['cancelled', 20],
      members: ['cancelled', 0],
    });
    const rLate = await JobsRest.putProgress(members.id, { percentage: 10 }, _ctx);
    chai.expect(rLate.status).to.equal(409);

    // the list cancels them too, also with a filter on the state
    const rOther = await JobsRest.post(resync, _ctx);
    await setLastActivity(rOther.value.id, 6);
    const rRunning = await JobsRest.getAll('state=notstarted', _ctx);
    chai.expect(rRunning.value).to.deep.equal([]);
    const rCancelled = await JobsRest.getAll('state=cancelled&projection=state', _ctx);
    chai.expect(rCancelled.value).to.deep.equal([{ state: 'cancelled' }, { state: 'cancelled' }]);
  }).timeout(10000);

  /**
   * a job that was ended only in part (its process stopped before the job itself was written) ends at the next look
   * after the timeout, with the state of its inner jobs
   */
  it('should end a job whose inner jobs all ended', async () => {
    const rJob = await JobsRest.post({ name: 'resync', innerJobs: [{ name: 'students' }] }, _ctx);
    const jobID = rJob.value.id;
    const collection = await JobsDatabase.innerJobsCollection(_ctx);
    await collection.updateMany({ jobID }, { $set: { state: 'success', percentage: 100 } });

    // the caller sends its last update again: the job ends
    const r = await JobsRest.putProgress(rJob.value.innerJobs[0].id, { state: 'success' }, _ctx);
    chai.expect(r.status).to.equal(200);
    chai.expect((await getProgress(jobID)).resync).to.deep.equal(['success', 100]);

    // the caller has stopped: the timeout ends it, as a success
    const rOther = await JobsRest.post({ name: 'resync', innerJobs: [{ name: 'students' }] }, _ctx);
    await collection.updateMany({ jobID: rOther.value.id }, { $set: { state: 'success', percentage: 100 } });
    await setLastActivity(rOther.value.id, 6);
    chai.expect((await getProgress(rOther.value.id)).resync).to.deep.equal(['success', 100]);
  }).timeout(10000);

  /**
   * a job is ended by its caller: what ended before stays, a failure before makes it failed
   */
  it('should end a job before its inner jobs', async () => {
    const rJob = await JobsRest.post(resync, _ctx);
    const jobID = rJob.value.id;
    const [students, groups] = rJob.value.innerJobs;
    await JobsRest.putProgress(groups.innerJobs[0].id, { state: 'failed', percentage: 40 }, _ctx);
    await JobsRest.putProgress(students.id, { percentage: 10 }, _ctx);

    // cancelled, but names failed before
    const r = await JobsRest.putState(jobID, { state: 'cancelled' }, _ctx);
    chai.expect(r).to.deep.equal({ status: 200, value: { id: jobID, state: 'failed' } });
    chai.expect(await getProgress(jobID)).to.deep.equal({
      resync: ['failed', 16],
      students: ['cancelled', 10],
      groups: ['failed', 20],
      names: ['failed', 40],
      members: ['cancelled', 0],
    });

    // a job that does not exist
    chai.expect((await JobsRest.putState('unknown', { state: 'failed' }, _ctx)).status).to.equal(404);
    chai.expect((await JobsRest.putProgress('unknown', { percentage: 1 }, _ctx)).status).to.equal(404);
  }).timeout(10000);

  /**
   * the public routes: an admin reads the jobs of its school, the newest first, and one with its inner jobs
   */
  it('should read the jobs over the public routes', async () => {
    const rFirst = await JobsRest.post({ name: 'first', innerJobs: [{ name: 'students' }] }, _ctx);
    const rSecond = await JobsRest.post({ name: 'second', innerJobs: [{ name: 'students' }] }, _ctx);
    const collection = await JobsDatabase.collection(_ctx);
    const older = { createdTimestamp: '2026-01-01T00:00:00.000Z' };
    await collection.updateOne({ id: rFirst.value.id }, { $set: older });

    // the list, without the inner jobs
    const resList = await supertest(TestConstants.WebServer)
      .get(`${JobsConstants.ApiPath}?limit=10`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    chai.expect(resList.status).to.equal(200);
    chai.expect(resList.body.data.map((job) => job.name)).to.deep.equal(['second', 'first']);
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
