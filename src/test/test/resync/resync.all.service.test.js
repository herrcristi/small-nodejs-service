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
  const done = { lastResyncTimestamp: now.toISOString(), failedTargets: null };
  let clock = null;

  before(async function () {});

  beforeEach(async function () {
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(ResyncNotificationsService, 'deleteAll').resolves({ status: 200, value: 2 });
    sinon.stub(ResyncTargetsService, 'resync').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * each service with its inner job, no ids are sent; then the notifications saved before the start are deleted
   */
  it('should call each service with its inner job', async () => {
    ResyncTargetsService.resync.callsFake(async () => {
      clock.tick(60 * 1000); // the work takes a minute
      return { status: 200, value: 1 };
    });

    // call
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);

    // check
    chai.expect(res).to.deep.equal(done);
    const { resync } = ResyncTargetsService;
    chai.expect(resync.args).to.deep.equal(innerJobs.map((innerJob) => [lockedSchool, innerJob, {}, _ctx]));
    const { deleteAll } = ResyncNotificationsService;
    chai.expect(deleteAll.args).to.deep.equal([[['users', 'students', 'groups'], now.toISOString(), _ctx]]);
    chai.expect(deleteAll.calledAfter(resync)).to.equal(true);
  }).timeout(10000);

  /**
   * a service that fails, or does not answer: the next ones are done, and it is called again the next minute; only its
   * notifications stay
   */
  it('should go on after a failure', async () => {
    ResyncTargetsService.resync.onFirstCall().resolves(fail);
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal({ failedTargets: ['users'] });
    chai.expect(ResyncTargetsService.resync.callCount).to.equal(3);
    chai.expect(ResyncNotificationsService.deleteAll.firstCall.args[0]).to.deep.equal(['students', 'groups']);

    // the notifications can not be deleted: they are only sent once more
    ResyncNotificationsService.deleteAll.resolves(fail);
    const rDone = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(rDone).to.deep.equal(done);
  }).timeout(10000);

  /**
   * its job is cancelled: nothing more is done, the resync is not done again before its regular time, and no
   * notification is deleted
   */
  it('should stop when its job is cancelled', async () => {
    ResyncTargetsService.resync.onFirstCall().resolves(fail);
    ResyncTargetsService.resync.onSecondCall().resolves({ status: 410, error: { message: 'Cancelled' } });
    const res = await ResyncAllService.resyncAll(lockedSchool, job, _ctx);
    chai.expect(res).to.deep.equal(done);
    chai.expect(ResyncTargetsService.resync.callCount).to.equal(2);
    chai.expect(ResyncNotificationsService.deleteAll.callCount).to.equal(0);
  }).timeout(10000);
});
