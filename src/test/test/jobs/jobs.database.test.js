const sinon = require('sinon');
const chai = require('chai');

const DBMgr = require('../../../core/utils/database-manager.utils.js');

const JobsDatabase = require('../../../services/jobs/jobs.database.js');

describe('Jobs Database', function () {
  const _ctx = { reqID: 'testReq', tenantID: 'school1', lang: 'en', service: 'Jobs' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the collections are per tenant: none without a school
   */
  it('should collection failed tenant', async () => {
    // call
    const jobs = await JobsDatabase.collection({ ..._ctx, tenantID: undefined });
    const innerJobs = await JobsDatabase.innerJobsCollection({ ..._ctx, tenantID: undefined });

    // check
    chai.expect(jobs).to.equal(null);
    chai.expect(innerJobs).to.equal(null);
  }).timeout(10000);

  /**
   * the configs of the database calls: of the jobs and of their inner jobs, with the time limit of a call
   */
  it('should getConfigs with success', async () => {
    // call
    const res = await JobsDatabase.getConfigs(_ctx);

    // check
    chai.expect(Object.keys(res)).to.deep.equal(['jobs', 'innerJobs']);
    chai.expect(res.jobs.serviceName).to.equal('jobs');
    chai.expect(res.innerJobs.serviceName).to.equal('jobs-inner');
    chai.expect(res.jobs.maxTimeMS).to.equal(DBMgr.getMaxTimeMS());
    chai.expect(res.innerJobs.maxTimeMS).to.equal(DBMgr.getMaxTimeMS());
  }).timeout(10000);

  /**
   * one of the two collections can not be dropped: the other one is still dropped, the failure is returned
   */
  it('should drop the other collection after a failure', async () => {
    // stub: the jobs fail
    const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };
    const stubDrop = sinon.stub(DBMgr, 'dropCollection');
    stubDrop.onFirstCall().resolves(fail);
    stubDrop.onSecondCall().resolves({ status: 200, value: true });

    // call
    const res = await JobsDatabase.drop(_ctx);

    // check
    chai.expect(stubDrop.args.map(([, name]) => name)).to.deep.equal(['jobs_school1', 'jobs-inner_school1']);
    chai.expect(res).to.deep.equal(fail);
  }).timeout(10000);
});
