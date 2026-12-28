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
    for (const fn of ['getAll', 'getOne', 'post', 'put', 'notification']) {
      sinon.stub(RestCommsUtils, fn).resolves(ok);
    }
    const job = { name: 'resync', innerJobs: [{ name: 'students' }] };
    const notification = { serviceName: 'schools', removed: [{ id: 'school1' }] };

    // call
    const results = [
      await JobsRest.getAll('state=inprogress', _ctx),
      await JobsRest.getOne('job1', { id: 1, percentage: 1 }, _ctx),
      await JobsRest.post(job, _ctx),
      await JobsRest.putProgress('students1', { percentage: 40 }, _ctx),
      await JobsRest.putState('job1', { state: 'cancelled' }, _ctx),
      await JobsRest.notification(notification, _ctx),
    ];

    // check
    results.forEach((res) => chai.expect(res).to.deep.equal(ok));
    chai.expect(RestCommsUtils.getAll.firstCall.args).to.deep.equal(['jobs', 'state=inprogress', _ctx]);
    chai.expect(RestCommsUtils.getOne.firstCall.args).to.deep.equal(['jobs', 'job1', { id: 1, percentage: 1 }, _ctx]);
    chai.expect(RestCommsUtils.post.firstCall.args).to.deep.equal(['jobs-internal', job, _ctx]);
    chai.expect(RestCommsUtils.put.args).to.deep.equal([
      ['jobs-internal', 'students1', { percentage: 40 }, _ctx, 'progress'],
      ['jobs-internal', 'job1', { state: 'cancelled' }, _ctx, 'state'],
    ]);
    chai.expect(RestCommsUtils.notification.firstCall.args).to.deep.equal(['jobs-internal', notification, _ctx]);
  }).timeout(10000);

  /**
   * in one process the calls reach the functions of the service (putProgress, putState)
   */
  it('should reach the functions of the service in one process', async () => {
    // stub
    const JobsService = require('../../../services/jobs/jobs.service.js');
    const stubProgress = sinon.stub(JobsService, 'putProgress').resolves(ok);
    const stubState = sinon.stub(JobsService, 'putState').resolves(ok);

    // call
    await JobsRest.putProgress('students1', { percentage: 40 }, _ctx);
    await JobsRest.putState('job1', { state: 'failed' }, _ctx);

    // check
    chai.expect(stubProgress.firstCall.args).to.deep.equal(['students1', { percentage: 40 }, _ctx]);
    chai.expect(stubState.firstCall.args).to.deep.equal(['job1', { state: 'failed' }, _ctx]);
  }).timeout(10000);
});
