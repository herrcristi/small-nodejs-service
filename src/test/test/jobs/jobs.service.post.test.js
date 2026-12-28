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
   * a job with inner jobs on two levels: all of them are written, the inner jobs first, each with its part of its parent
   * and of the job
   */
  it('should post with success', async () => {
    // stub: the writes answer what they got
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll').callsFake((config, objs) => ({ status: 201, value: objs }));
    const stubPost = sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));

    // call
    const groups = { name: 'groups', quota: 60, innerJobs: [{ name: 'names' }, { name: 'members' }] };
    const job = { name: 'resync', innerJobs: [{ name: 'students', quota: 40 }, groups] };
    const res = await JobsService.post(job, _ctx);

    // check: the inner jobs are written first, in their collection
    chai.expect(stubPostAll.calledBefore(stubPost)).to.equal(true);
    chai.expect(stubPostAll.firstCall.args[0].serviceName).to.equal('jobs-inner');
    chai.expect(stubPost.firstCall.args[0].serviceName).to.equal('jobs');

    // check: the parts, the parents
    const written = stubPostAll.firstCall.args[1];
    const jobID = stubPost.firstCall.args[1].id;
    const [students, groupsJob, names, members] = written;
    chai.expect(written.map((o) => [o.name, o.quota, o.jobQuota, o.hasInnerJobs, o.parentID])).to.deep.equal([
      ['students', 40, 40, false, jobID],
      ['groups', 60, 60, true, jobID],
      ['names', 50, 30, false, groupsJob.id],
      ['members', 50, 30, false, groupsJob.id],
    ]);
    for (const innerJob of written) {
      chai.expect(innerJob.jobID).to.equal(jobID);
      chai.expect(innerJob.expiresAt).to.be.a('date'); // the database removes it later
    }

    // check: the answer, a job with its inner jobs in it, none started
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        id: jobID,
        type: 'job',
        name: 'resync',
        state: 'notstarted',
        percentage: 0,
        innerJobs: [
          { id: students.id, type: 'inner-job', name: 'students', state: 'notstarted', percentage: 0, quota: 40 },
          {
            id: groupsJob.id,
            type: 'inner-job',
            name: 'groups',
            state: 'notstarted',
            percentage: 0,
            quota: 60,
            innerJobs: [
              { id: names.id, type: 'inner-job', name: 'names', state: 'notstarted', percentage: 0, quota: 50 },
              { id: members.id, type: 'inner-job', name: 'members', state: 'notstarted', percentage: 0, quota: 50 },
            ],
          },
        ],
      },
    });
  }).timeout(10000);

  /**
   * without quotas the inner jobs share their parent equally; the only one is all of it
   */
  it('should share the parent equally without quotas', async () => {
    // stub
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll').callsFake((config, objs) => ({ status: 201, value: objs }));
    sinon.stub(DbOpsUtils, 'post').callsFake((config, obj) => ({ status: 201, value: obj }));

    // call: one inner job, then four
    await JobsService.post({ name: 'resync', innerJobs: [{ name: 'students' }] }, _ctx);
    const innerJobs = [{ name: 'students' }, { name: 'groups' }, { name: 'professors' }, { name: 'schedules' }];
    await JobsService.post({ name: 'resync', innerJobs }, _ctx);

    // check
    chai.expect(stubPostAll.firstCall.args[1].map((o) => o.quota)).to.deep.equal([100]);
    chai.expect(stubPostAll.secondCall.args[1].map((o) => o.quota)).to.deep.equal([25, 25, 25, 25]);
  }).timeout(10000);

  /**
   * post failed tenant, or validation: nothing is written
   */
  it('should post refuse a request that is not valid', async () => {
    // stub: no write is expected
    const stubPostAll = sinon.stub(DbOpsUtils, 'postAll');

    // call
    const job = { name: 'resync', innerJobs: [{ name: 'students' }] };
    const resTenant = await JobsService.post(job, { ..._ctx, tenantID: undefined });
    const resSchema = await JobsService.post({ name: 'resync' }, _ctx);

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
    const job = { name: 'resync', innerJobs: [{ name: 'students' }] };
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
