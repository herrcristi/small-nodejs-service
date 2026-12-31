const sinon = require('sinon');
const chai = require('chai');

const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * the resync of all the references of a school
 */
describe('Resync All Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const now = new Date('2026-12-28T10:00:00.000Z');
  const fail = { status: 500, error: { message: 'Failed' } };
  const lockedSchool = { id: 'school1', lockID: 'L1' };
  const innerJobs = ['users', 'students', 'groups'].map((targetServiceName) => ({ targetServiceName }));
  const job = { id: 'job1', innerJobs };
  const done = { startedAt: now.toISOString(), isCancelled: false, failedTargetServicesNames: [] };
  let clock = null;

  before(async function () {});

  beforeEach(async function () {
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(ResyncNotificationsService, 'deleteAll').resolves({ status: 200, value: 2 });
    sinon.stub(ResyncTargetsService, 'resyncTargetService').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * each service with its inner job, no ids are sent; then the notifications saved before the start are deleted
   */
  it('should call each service with its inner job', async () => {
    ResyncTargetsService.resyncTargetService.callsFake(async () => {
      clock.tick(60 * 1000); // the work takes a minute
      return { status: 200, value: 1 };
    });

    // call
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: done });
    const { resyncTargetService } = ResyncTargetsService;
    chai
      .expect(resyncTargetService.args)
      .to.deep.equal(innerJobs.map((innerJob) => [lockedSchool, innerJob, {}, _ctx]));
    const { deleteAll } = ResyncNotificationsService;
    chai.expect(deleteAll.args).to.deep.equal([[['users', 'students', 'groups'], now.toISOString(), _ctx]]);
    chai.expect(deleteAll.calledAfter(resyncTargetService)).to.equal(true);
  }).timeout(10000);

  /**
   * a service that fails, or does not answer: the next ones are done, and only its notifications stay
   */
  it('should go on after a failure', async () => {
    ResyncTargetsService.resyncTargetService.onFirstCall().resolves(fail);
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { ...done, failedTargetServicesNames: ['users'] } });
    chai.expect(ResyncTargetsService.resyncTargetService.callCount).to.equal(3);
    chai.expect(ResyncNotificationsService.deleteAll.firstCall.args[0]).to.deep.equal(['students', 'groups']);

    // the notifications can not be deleted: they are only sent once more
    ResyncNotificationsService.deleteAll.resolves(fail);
    const rDone = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(rDone).to.deep.equal({ status: 200, value: done });
  }).timeout(10000);

  /**
   * its job is cancelled: nothing more is done, and no notification is deleted
   */
  it('should stop when its job is cancelled', async () => {
    ResyncTargetsService.resyncTargetService.onFirstCall().resolves(fail);
    ResyncTargetsService.resyncTargetService.onSecondCall().resolves({ status: 410, error: { message: 'Cancelled' } });
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    const value = { ...done, isCancelled: true, failedTargetServicesNames: ['users'] };
    chai.expect(res).to.deep.equal({ status: 200, value });
    chai.expect(ResyncTargetsService.resyncTargetService.callCount).to.equal(2);
    chai.expect(ResyncNotificationsService.deleteAll.callCount).to.equal(0);
  }).timeout(10000);
});
