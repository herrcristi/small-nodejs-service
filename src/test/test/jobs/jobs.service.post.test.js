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
   * a job with inner jobs on two levels: all of them are written, the inner jobs first, with their translated texts (their
   * parts of their parents: jobs.utils.test.js)
   */
  it('should post with success', async () => {
    // stub: the writes answer what they got
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll').callsFake((config, objs) => ({ status: 201, value: objs }));
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));

    // call
    const groups = { titleID: 'groups', quota: 60, innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] };
    const students = { titleID: 'students', quota: 40, messageID: 'of {school}', params: { school: 'North' } };
    const job = { jobType: 'resync', titleID: 'Fix {school}', params: { school: 'North' } };
    const res = await JobsService.post({ ...job, innerJobs: [students, groups] }, _ctx);

    // check: the inner jobs are written first, in their collection; the database removes all of them later
    chai.expect(stubPostAll.calledBefore(stubPost)).to.equal(true);
    const [innerConfig, written] = stubPostAll.firstCall.args;
    const [config, writtenJob] = stubPost.firstCall.args;
    chai.expect([innerConfig.serviceName, config.serviceName]).to.deep.equal(['jobs-inner', 'jobs']);
    chai.expect(written.map((o) => o.titleID)).to.deep.equal(['students', 'groups', 'names', 'members']);
    for (const obj of [writtenJob, ...written]) {
      chai.expect(obj.expiresAt).to.be.a('date');
      chai.expect(obj.jobID || obj.id).to.equal(writtenJob.id);
    }

    // check: the translated texts, with their params
    chai.expect(writtenJob).to.include({ type: 'job', jobType: 'resync', titleID: 'Fix {school}' });
    chai.expect(writtenJob._lang_en.title).to.equal('Fix North');
    chai.expect(written[0]._lang_en).to.include({ title: 'students', message: 'of North' });

    // check: the answer, a job with its inner jobs in it, none started
    chai.expect(res.status).to.equal(201);
    chai.expect(res.value).to.include({ id: writtenJob.id, jobType: 'resync', state: 'notstarted', percentage: 0 });
    chai.expect(res.value.params).to.deep.equal({ school: 'North' });
    chai.expect(res.value).to.not.have.any.keys('expiresAt', 'jobID');
    const [resStudents, resGroups] = res.value.innerJobs;
    chai.expect(resStudents).to.include({ id: written[0].id, titleID: 'students', quota: 40, state: 'notstarted' });
    chai.expect(resGroups.innerJobs.map((o) => [o.id, o.titleID, o.quota])).to.deep.equal([
      [written[2].id, 'names', 50],
      [written[3].id, 'members', 50],
    ]);
  }).timeout(10000);

  /**
   * post failed tenant, or validation: nothing is written
   */
  it('should post refuse a request that is not valid', async () => {
    // stub: no write is expected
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
   * the inner jobs or the job can not be written: nothing of the job is left
   */
  it('should post remove the inner jobs after a failure', async () => {
    const job = { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] };
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll');
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves(fail);
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteAll').resolves({ status: 200, value: 1 });

    // case: the inner jobs fail, the job is not written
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
