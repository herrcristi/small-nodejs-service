const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const JobsService = require('../../../services/jobs/jobs.service.js');

describe('Jobs Service post', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a job with inner jobs on two levels: all of them are posted, the inner jobs first, with their translated texts (their
   * parts of their parents: jobs.utils.test.js)
   */
  it('should post with success', async () => {
    // stub: the calls answer what they got
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll').callsFake((config, objs) => ({ status: 201, value: objs }));
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));

    // call
    const groups = { titleID: 'groups', parentQuota: 60, innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] };
    const students = { titleID: 'students', parentQuota: 40, messageID: 'of {school}', params: { school: 'North' } };
    const job = { jobType: 'resync', titleID: 'Fix {school}', params: { school: 'North' } };
    const userCtx = { ..._ctx, userID: 'user1', username: 'jane.smith@testdomain.test' };
    const res = await JobsService.post({ ...job, innerJobs: [students, groups] }, userCtx);

    // check: the inner jobs are posted first, in their collection; the database removes all of them later
    chai.expect(stubPostAll.calledBefore(stubPost)).to.equal(true);
    const [innerConfig, posted] = stubPostAll.firstCall.args;
    const [config, postedJob] = stubPost.firstCall.args;
    chai.expect([innerConfig.serviceName, config.serviceName]).to.deep.equal(['jobs-inner', 'jobs']);
    chai.expect(posted.map((o) => o.titleID)).to.deep.equal(['students', 'groups', 'names', 'members']);
    for (const obj of [postedJob, ...posted]) {
      chai.expect(obj.expiresAt).to.be.a('date');
      chai.expect(obj.jobID || obj.id).to.equal(postedJob.id);
    }

    // check: the job has the user who created it (not its inner jobs)
    const user = { id: 'user1', username: 'jane.smith@testdomain.test' };
    chai.expect(postedJob.user).to.deep.equal(user);
    chai.expect(res.value.user).to.deep.equal(user);
    chai.expect(posted.filter((obj) => obj.user)).to.deep.equal([]);

    // check: the translated texts, with their params
    chai.expect(postedJob).to.include({ type: 'job', jobType: 'resync', titleID: 'Fix {school}' });
    chai.expect(postedJob._lang_en.title).to.equal('Fix North');
    chai.expect(posted[0]._lang_en).to.include({ title: 'students', message: 'of North' });

    // check: the answer, a job with its inner jobs in it, none started
    chai.expect(res.status).to.equal(201);
    chai.expect(res.value).to.include({ id: postedJob.id, jobType: 'resync', state: 'notstarted', percentage: 0 });
    chai.expect(res.value.params).to.deep.equal({ school: 'North' });
    chai.expect(res.value).to.not.have.any.keys('expiresAt', 'jobID');
    const [resStudents, resGroups] = res.value.innerJobs;
    chai
      .expect(resStudents)
      .to.include({ id: posted[0].id, titleID: 'students', parentQuota: 40, state: 'notstarted' });
    chai.expect(resGroups.innerJobs.map((o) => [o.id, o.titleID, o.parentQuota])).to.deep.equal([
      [posted[2].id, 'names', 50],
      [posted[3].id, 'members', 50],
    ]);
  }).timeout(10000);

  /**
   * an internal job (a work between two services): nobody looks at it after its end, so it is removed after a day
   */
  it('should post an internal job', async () => {
    sinon.stub(DbOpsUtils, 'postAll').callsFake((config, objs) => ({ status: 201, value: objs }));
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));
    const job = { jobType: 'resync', titleID: 'students', innerJobs: [{ titleID: 'students' }] };
    const getDays = (obj) => Math.round((obj.expiresAt - Date.now()) / (24 * 60 * 60 * 1000));

    chai.expect((await JobsService.post({ ...job, isInternal: true }, _ctx)).status).to.equal(201);
    await JobsService.post(job, _ctx);
    const [internalJob, shownJob] = stubPost.args.map(([, obj]) => obj);
    chai.expect([internalJob.isInternal, getDays(internalJob)]).to.deep.equal([true, 1]);
    chai.expect([shownJob.isInternal, getDays(shownJob)]).to.deep.equal([undefined, 30]);
  }).timeout(10000);

  /**
   * an internal job with an id: it replaces the job of the last try, and its inner jobs have new ids
   */
  it('should post replace an internal job', async () => {
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll');
    stubPostAll.callsFake((config, objs) => ({ status: 201, value: objs }));
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteAll').resolves({ status: 200, value: 1 });
    const innerJobs = [{ titleID: 'students' }];
    const job = { jobType: 'resync', titleID: 'students', isInternal: true, id: 'resync-students', innerJobs };

    // call
    const res = await JobsService.post(job, _ctx);
    const rNext = await JobsService.post(job, _ctx);

    // check: the last one is deleted first
    chai.expect([res.status, res.value.id, rNext.value.id]).to.deep.equal([201, 'resync-students', 'resync-students']);
    const deleted = stubDelete.args.slice(0, 2).map(([config, { filter }]) => [config.serviceName, filter]);
    chai.expect(deleted).to.deep.equal([
      ['jobs', { id: 'resync-students' }],
      ['jobs-inner', { jobID: 'resync-students' }],
    ]);
    chai.expect(stubDelete.secondCall.calledBefore(stubPostAll.firstCall)).to.equal(true);
    chai.expect(stubPostAll.firstCall.args[1][0].jobID).to.equal('resync-students');
    chai.expect(res.value.innerJobs[0].id).to.not.equal(rNext.value.innerJobs[0].id);

    // the last one can not be deleted: nothing is posted
    stubPost.resetHistory();
    for (const call of [0, 1]) {
      stubDelete.reset();
      stubDelete.resolves({ status: 200, value: 1 });
      stubDelete.onCall(call).resolves(fail);
      chai.expect(await JobsService.post(job, _ctx)).to.deep.equal(fail);
    }
    chai.expect(stubPost.callCount).to.equal(0);

    // only for the internal ones
    chai.expect((await JobsService.post({ ...job, isInternal: undefined }, _ctx)).status).to.equal(400);
    chai.expect((await JobsService.post({ ...job, isInternal: false }, _ctx)).status).to.equal(400);
  }).timeout(10000);

  /**
   * post failed tenant, or validation: nothing is posted
   */
  it('should post refuse a request that is not valid', async () => {
    // stub: no call is expected
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll');

    // call
    const job = { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] };
    const resTenant = await JobsService.post(job, { ..._ctx, tenantID: undefined });
    const resSchema = await JobsService.post({ jobType: 'resync', titleID: 'resync' }, _ctx);

    // check
    chai.expect(resTenant.status).to.equal(400);
    chai.expect(resTenant.error.message).to.equal('Missing tenant');
    chai.expect(resSchema.status).to.equal(400);
    chai.expect(resSchema.error.message).to.include('"innerJobs" is required');
    chai.expect(stubPostAll.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the inner jobs or the job can not be posted: nothing of the job is left
   */
  it('should post remove the inner jobs after a failure', async () => {
    const job = { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] };
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll');
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves(fail);
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteAll').resolves({ status: 200, value: 1 });

    // case: the inner jobs fail, the job is not posted
    stubPostAll.resolves(fail);
    chai.expect(await JobsService.post(job, _ctx)).to.deep.equal(fail);
    chai.expect(stubPost.callCount).to.equal(0);
    chai.expect(stubDelete.callCount).to.equal(1);

    // case: the job fails, and the delete too (logged): the first failure is answered
    stubPostAll.resolves({ status: 201, value: [] });
    stubDelete.resolves({ status: 503, error: { message: 'Test delete message', error: new Error('Test error') } });
    chai.expect(await JobsService.post(job, _ctx)).to.deep.equal(fail);
    const jobID = stubPost.firstCall.args[1].id;
    chai.expect(stubDelete.secondCall.args[1]).to.deep.equal({ filter: { jobID } });
  }).timeout(10000);
});
