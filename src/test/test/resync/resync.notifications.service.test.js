const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * the failed notifications: saved, then the target services are notified again
 */
describe('Resync Notifications Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Failed' } };
  const done = (count) => ({ status: 200, value: count });

  const conflict = { status: 409, error: { message: 'Locked' } };

  // the saved notifications (the database), and the target services that have some
  let saved = null;
  let flagged = null;
  const lockedStudents = { id: 'school1_students', lockID: 'L1' };

  // the calls of the target services: [referencesInfo, ...]
  const getCalls = () => ResyncTargetsService.resyncTargetService.args.map(([, , referencesInfo]) => referencesInfo);

  before(async function () {});

  beforeEach(async function () {
    saved = [];
    flagged = new Set();
    let nextID = 1;
    sinon.stub(DbOpsUtils, 'enumAll').callsFake(async (config, { filter }, iterator, ctx, { chunkSize }) => {
      // the ones with a previous id, or without it, that were not given yet
      iterator.givenIDs ??= [];
      const isAsked = (item) => {
        const isOfService = item.targetServiceName === filter.targetServiceName;
        return isOfService && (filter.previousID ? !!item.previousID : !item.previousID);
      };
      const found = saved.filter((item) => isAsked(item) && !iterator.givenIDs.includes(item.id)).slice(0, chunkSize);
      iterator.givenIDs.push(...found.map(({ id }) => id));
      return { status: 200, value: found };
    });
    sinon.stub(DbOpsUtils, 'postAll').callsFake(async (config, infos) => {
      const posted = infos.map((info) => ({ id: `N${nextID++}`, ...info }));
      saved.push(...posted);
      return { status: 201, value: posted };
    });
    sinon.stub(DbOpsUtils, 'deleteAll').callsFake(async (config, { filter }) => {
      saved = saved.filter((item) => !filter.id.$in.includes(item.id));
      return { status: 200, value: filter.id.$in.length };
    });
    sinon.stub(ResyncLocksService, 'setHasNotifications').callsFake(async (targetServiceName) => {
      flagged.add(targetServiceName);
      return { status: 200, value: {} };
    });
    sinon.stub(ResyncLocksService, 'lockForNotifications').callsFake(async (targetServiceName) => {
      const isFlagged = flagged.delete(targetServiceName);
      return isFlagged ? { status: 200, value: { id: `school1_${targetServiceName}`, lockID: 'L1' } } : conflict;
    });
    sinon.stub(ResyncLocksService, 'extendLock').resolves({ status: 200, value: true });
    sinon.stub(ResyncLocksService, 'unlock').callsFake(async ({ id }, isDone) => {
      if (!isDone) {
        flagged.add(id.replace('school1_', ''));
      }
      return { status: 200, value: {} };
    });
    sinon.stub(ResyncJobsService, 'postInternal').callsFake(async (targetServiceName) => {
      return { status: 201, value: { id: 'J1', targetServiceName } };
    });
    sinon.stub(ResyncTargetsService, 'resyncTargetService').resolves(done(1));
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * saved for 7 days, then it is set that the target service has notifications
   */
  it('should save notifications', async () => {
    const infos = [
      { referenceServiceName: 'classes', referenceID: 'math' },
      { referenceServiceName: 'classes', referenceID: 'art' },
    ];
    const res = await ResyncNotificationsService.post('students', infos, _ctx);
    chai.expect(res).to.deep.equal({ status: 201, value: 2 });
    const savedIDs = saved.map((item) => [item.targetServiceName, item.referenceServiceName, item.referenceID]);
    chai.expect(savedIDs).to.deep.equal([
      ['students', 'classes', 'math'],
      ['students', 'classes', 'art'],
    ]);
    chai.expect(saved[0].expiresAt - new Date()).to.be.within(7 * 24 * 3600 * 1000 - 5000, 7 * 24 * 3600 * 1000);
    chai.expect(ResyncLocksService.setHasNotifications.args).to.deep.equal([['students', _ctx]]);
    chai.expect(ResyncLocksService.setHasNotifications.calledAfter(DbOpsUtils.postAll)).to.equal(true);

    // failures
    ResyncLocksService.setHasNotifications.resolves(fail);
    chai.expect(await ResyncNotificationsService.post('students', infos, _ctx)).to.deep.equal(fail);
    DbOpsUtils.postAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.post('students', infos, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a target service gets only its notifications, each object once, a call for each service that has the changes, in
   * their order; each call has its own internal job
   */
  it('should notify a target service', async () => {
    const infos = [
      { referenceServiceName: 'groups', referenceID: 'A' },
      { referenceServiceName: 'classes', referenceID: 'math' },
      { referenceServiceName: 'classes', referenceID: 'math' },
      { referenceServiceName: 'classes', referenceID: 'art' },
    ];
    await ResyncNotificationsService.post('students', infos, _ctx);
    await ResyncNotificationsService.post('schedules', infos.slice(0, 1), _ctx);

    // call
    const res = await ResyncNotificationsService.notifyTargetService('students', _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(saved.map((item) => item.targetServiceName)).to.deep.equal(['schedules']);
    chai.expect(getCalls()).to.deep.equal([
      { referenceServiceName: 'classes', referenceIDs: ['math', 'art'], previousIDs: [] },
      { referenceServiceName: 'groups', referenceIDs: ['A'], previousIDs: [] },
    ]);
    const [locked, innerJob, , ctx] = ResyncTargetsService.resyncTargetService.firstCall.args;
    const job = { id: 'J1', targetServiceName: 'students' };
    chai.expect([locked, innerJob, ctx]).to.deep.equal([lockedStudents, job, _ctx]);
    const { postInternal } = ResyncJobsService;
    chai.expect(postInternal.args).to.deep.equal([1, 2].map(() => ['students', _ctx]));

    // locked, one step for each call, then unlocked, until it has none anymore
    chai.expect(ResyncLocksService.extendLock.args).to.deep.equal([1, 2].map(() => [lockedStudents, _ctx]));
    chai.expect(ResyncLocksService.unlock.args).to.deep.equal([[lockedStudents, true, _ctx]]);
    chai.expect(ResyncLocksService.lockForNotifications.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * one that is saved while the target service is called: it is sent right after it
   */
  it('should notify again what is saved meanwhile', async () => {
    const post = async (referenceID) => {
      await ResyncNotificationsService.post('students', [{ referenceServiceName: 'classes', referenceID }], _ctx);
    };
    await post('math');
    ResyncTargetsService.resyncTargetService.onFirstCall().callsFake(async () => {
      await post('art');
      return done(1);
    });
    const res = await ResyncNotificationsService.notifyTargetService('students', _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(getCalls().map(({ referenceIDs }) => referenceIDs)).to.deep.equal([['math'], ['art']]);
    chai.expect(ResyncLocksService.unlock.callCount).to.equal(2);
    chai.expect(saved).to.deep.equal([]);
  }).timeout(10000);

  /**
   * another work calls it, or it has none, or the school was deleted: nothing to do; a failure of the database
   */
  it('should leave a target service that is locked', async () => {
    await ResyncNotificationsService.post('students', [{ referenceServiceName: 'classes', referenceID: 'math' }], _ctx);
    for (const status of [409, 404]) {
      ResyncLocksService.lockForNotifications.resolves({ status, error: { message: 'Not locked' } });
      const res = await ResyncNotificationsService.notifyTargetService('students', _ctx);
      chai.expect(res).to.deep.equal({ status: 200, value: true });
    }
    ResyncLocksService.lockForNotifications.resolves(fail);
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(fail);
    chai.expect(saved).to.have.length(1);
    chai.expect(getCalls()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * 5000 at a time; an object that got another id before the ones that may ask for its previous id
   */
  it('should notify 5000 at a time, the new ids first', async () => {
    const infos = Array.from({ length: 7500 }, (value, index) => {
      return { referenceServiceName: 'students', referenceID: `student${index}` };
    });
    await ResyncNotificationsService.post('groups', infos, _ctx);
    const linked = { referenceServiceName: 'students', referenceID: 'new', previousID: 'student0' };
    await ResyncNotificationsService.post('groups', [linked], _ctx);

    await ResyncNotificationsService.notifyTargetService('groups', _ctx);
    const calls = getCalls();
    chai.expect(calls.map(({ referenceIDs }) => referenceIDs.length)).to.deep.equal([1, 5000, 2500]);
    const previousIDs = [{ id: 'new', previousID: 'student0' }];
    chai.expect(calls[0]).to.deep.equal({ referenceServiceName: 'students', referenceIDs: ['new'], previousIDs });
    chai.expect(saved).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a call that fails, or whose job can not be posted: its notifications stay, also the next 5000 about the same
   * service, and the ones about the other services are sent; the target service has notifications for the next time
   */
  it('should keep the notifications of a call that fails', async () => {
    const infos = Array.from({ length: 5000 }, (value, index) => {
      return { referenceServiceName: 'classes', referenceID: `class${index}` };
    });
    const others = ['classes', 'groups'].map((referenceServiceName) => ({ referenceServiceName, referenceID: 'A' }));
    await ResyncNotificationsService.post('students', [...infos, ...others], _ctx);
    ResyncTargetsService.resyncTargetService.callsFake(async (locked, job, { referenceServiceName }) => {
      return referenceServiceName === 'classes' ? fail : done(1);
    });
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(fail);
    chai.expect(getCalls().map((call) => call.referenceServiceName)).to.deep.equal(['classes', 'groups']);
    chai.expect(saved).to.have.length(5001);
    chai.expect(ResyncLocksService.unlock.args).to.deep.equal([[lockedStudents, false, _ctx]]);

    // no job: the service is not called
    ResyncTargetsService.resyncTargetService.resetHistory();
    ResyncJobsService.postInternal.callsFake(async () => fail);
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(fail);
    chai.expect(saved).to.have.length(5001);
    chai.expect(getCalls()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a notification that can not be removed, or read: the work ends (it is done again the next time)
   */
  it('should keep the notifications after a failure of the database', async () => {
    const infos = ['classes', 'groups'].map((referenceServiceName) => ({ referenceServiceName, referenceID: 'A' }));
    await ResyncNotificationsService.post('students', infos, _ctx);
    DbOpsUtils.deleteAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(fail);
    chai.expect(getCalls()).to.have.length(1);
    DbOpsUtils.enumAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(fail);
    chai.expect(saved).to.have.length(2);
    chai.expect([...flagged]).to.deep.equal(['students']);
  }).timeout(10000);

  /**
   * another process has the target service now: nothing more is done
   */
  it('should stop when another process has the target service', async () => {
    await ResyncNotificationsService.post('students', [{ referenceServiceName: 'classes', referenceID: 'math' }], _ctx);
    ResyncLocksService.extendLock.resolves(conflict);
    chai.expect(await ResyncNotificationsService.notifyTargetService('students', _ctx)).to.deep.equal(conflict);
    chai.expect(getCalls()).to.deep.equal([]);
    chai.expect(saved).to.have.length(1);
  }).timeout(10000);

  /**
   * the schools: only the users service references them, the other services are notified again of the deleted ones,
   * without a job
   */
  it('should notify again the deleted schools', async () => {
    const stubNotify = sinon.stub(ResyncTargetsService, 'notifyDeletedSchools').resolves(done(1));
    for (const targetServiceName of ['jobs', 'users']) {
      const infos = [{ referenceServiceName: 'schools', referenceID: 'A' }];
      await ResyncNotificationsService.post(targetServiceName, infos, _ctx);
      const res = await ResyncNotificationsService.notifyTargetService(targetServiceName, _ctx);
      chai.expect(res).to.deep.equal({ status: 200, value: true });
    }
    chai.expect(stubNotify.args).to.deep.equal([['jobs', ['A'], _ctx]]);
    chai.expect(ResyncJobsService.postInternal.args).to.deep.equal([['users', _ctx]]);
  }).timeout(10000);
});
