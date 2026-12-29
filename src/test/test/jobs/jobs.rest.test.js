const sinon = require('sinon');
const chai = require('chai');

const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const JobsRest = require('../../../services/rest/jobs.rest.js');

describe('Jobs Rest', function () {
  const _ctx = { tenantID: 'school1', reqID: 'testReq', lang: 'en', service: 'Service' };
  const ok = { status: 200, value: 'dummy' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the reads use the public routes, the changes the internal ones
   */
  it('should call the jobs service', async () => {
    // stub
    for (const fn of ['getAll', 'getOne', 'post', 'put', 'patch', 'notification']) {
      sinon.stub(RestCommsUtils, fn).resolves(ok);
    }
    const job = { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] };
    const notification = { serviceName: 'schools', removed: [{ id: 'school1' }] };

    // call
    const results = [
      await JobsRest.getAll('state=inprogress', _ctx),
      await JobsRest.getOne('job1', { id: 1, percentage: 1 }, _ctx),
      await JobsRest.post(job, _ctx),
      await JobsRest.put('students1', { percentage: 40 }, _ctx),
      await JobsRest.patch('job1', { set: { state: 'failed' } }, _ctx),
      await JobsRest.notification(notification, _ctx),
    ];

    // check
    results.forEach((res) => chai.expect(res).to.deep.equal(ok));
    chai.expect(RestCommsUtils.getAll.firstCall.args).to.deep.equal(['jobs', 'state=inprogress', _ctx]);
    chai.expect(RestCommsUtils.getOne.firstCall.args).to.deep.equal(['jobs', 'job1', { id: 1, percentage: 1 }, _ctx]);
    chai.expect(RestCommsUtils.post.firstCall.args).to.deep.equal(['jobs-internal', job, _ctx]);
    chai.expect(RestCommsUtils.put.args).to.deep.equal([['jobs-internal', 'students1', { percentage: 40 }, _ctx]]);
    const patchInfo = { set: { state: 'failed' } };
    chai.expect(RestCommsUtils.patch.args).to.deep.equal([['jobs-internal', 'job1', patchInfo, _ctx]]);
    chai.expect(RestCommsUtils.notification.firstCall.args).to.deep.equal(['jobs-internal', notification, _ctx]);
  }).timeout(10000);

  /**
   * in one process the calls reach the functions of the service (put, patch)
   */
  it('should reach the functions of the service in one process', async () => {
    // stub, before the setup of the direct calls (it takes the functions of the service)
    const JobsService = require('../../../services/jobs/jobs.service.js');
    const JobsConfig = require('../../../services/jobs/jobs.config.js');
    const stubPut = sinon.stub(JobsService, 'put').resolves(ok);
    const stubPatch = sinon.stub(JobsService, 'patch').resolves(ok);
    const config = await RestCommsUtils.getConfig();
    const local = { ...config.local };
    JobsConfig.initComms(local, {});
    sinon.stub(config, 'local').value(local);

    // call
    await JobsRest.put('students1', { percentage: 40 }, _ctx);
    await JobsRest.patch('job1', { set: { state: 'failed' } }, _ctx);

    // check
    chai.expect(stubPut.firstCall.args).to.deep.equal(['students1', { percentage: 40 }, _ctx]);
    chai.expect(stubPatch.firstCall.args).to.deep.equal(['job1', { set: { state: 'failed' } }, _ctx]);
  }).timeout(10000);
});
