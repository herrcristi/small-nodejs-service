const sinon = require('sinon');
const chai = require('chai');

const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncFullService = require('../../../services/resync/resync.full.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * the resync of all the references of a school
 */
describe('Resync Full Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Failed' } };
  const { ResyncDelay, ResyncRetryDelay } = ResyncConstants;
  const lockedSchool = { id: 'school1', lockID: 'L1' };
  const innerJobs = ['users', 'students', 'groups'].map((targetServiceName) => ({ targetServiceName }));
  const job = { id: 'job1', innerJobs };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(ResyncNotificationsService, 'sendAll').resolves({ status: 200, value: 2 });
    sinon.stub(ResyncTargetsService, 'resync').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * each service with its inner job, no ids are sent; then the notifications that are saved, also meanwhile
   */
  it('should call each service with its inner job', async () => {
    const res = await ResyncFullService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal({ isSent: true, resyncDelay: ResyncDelay });
    const { resync } = ResyncTargetsService;
    chai.expect(resync.args).to.deep.equal(innerJobs.map((innerJob) => [lockedSchool, innerJob, {}, _ctx]));
    chai.expect(ResyncNotificationsService.sendAll.args).to.deep.equal([[lockedSchool, _ctx]]);
    chai.expect(ResyncNotificationsService.sendAll.calledAfter(resync)).to.equal(true);
  }).timeout(10000);

  /**
   * a service that fails, or does not answer: the next ones are done; the resync is done again sooner
   */
  it('should go on after a failure', async () => {
    ResyncTargetsService.resync.onFirstCall().resolves(fail);
    const res = await ResyncFullService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal({ isSent: true, resyncDelay: ResyncRetryDelay });
    chai.expect(ResyncTargetsService.resync.callCount).to.equal(3);

    // only the failed notifications can not be sent: they have their own time
    ResyncTargetsService.resync.onFirstCall().resolves({ status: 200, value: 0 });
    ResyncTargetsService.resync.resetHistory();
    ResyncNotificationsService.sendAll.resolves(fail);
    const notSent = { isSent: false, resyncDelay: ResyncDelay };
    chai.expect(await ResyncFullService.resyncAll(lockedSchool, job, _ctx)).to.deep.equal(notSent);
  }).timeout(10000);

  /**
   * its job is cancelled: nothing more is done, and the resync is not done again sooner
   */
  it('should stop when its job is cancelled', async () => {
    ResyncTargetsService.resync.onSecondCall().resolves({ status: 410, error: { message: 'Cancelled' } });
    const res = await ResyncFullService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal({ isSent: false, resyncDelay: ResyncDelay });
    chai.expect(ResyncTargetsService.resync.callCount).to.equal(2);
    chai.expect(ResyncNotificationsService.sendAll.callCount).to.equal(0);
  }).timeout(10000);
});
