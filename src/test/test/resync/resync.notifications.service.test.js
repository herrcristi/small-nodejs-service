const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * the failed notifications: saved, then the target services are notified again
 */
describe('Resync Notifications Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Failed' } };
  const done = (count) => ({ status: 200, value: count });

  // the saved notifications (the database)
  let saved = null;
  const lockedSchool = { id: 'school1', lockID: 'L1' };

  // the calls of a target service: [referencesInfo, ...]
  const getServiceCalls = (targetServiceName) => {
    const calls = ResyncTargetsService.resyncTargetService.args.filter(
      ([, job]) => job.targetServiceName === targetServiceName
    );
    return calls.map(([, , referencesInfo]) => referencesInfo);
  };

  before(async function () {});

  beforeEach(async function () {
    saved = [];
    let nextID = 1;
    sinon.stub(DbOpsUtils, 'enumAll').callsFake(async (config, { filter }, iterator, ctx, { chunkSize }) => {
      // the ones with a previous id, or without it, that were not given yet
      iterator.givenIDs ??= [];
      const isAsked = (item) => (filter.previousID ? !!item.previousID : !item.previousID);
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
    sinon.stub(ResyncSchoolsService, 'setSchoolHasNotifications').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'extendSchoolLock').resolves({ status: 200, value: true });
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
   * saved for 7 days, then it is set that the school has notifications
   */
  it('should save notifications', async () => {
    const infos = [
      { referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'math' },
      { referenceServiceName: 'classes', targetServiceName: 'students', referenceID: 'art' },
    ];
    const res = await ResyncNotificationsService.post(infos, _ctx);
    chai.expect(res).to.deep.equal({ status: 201, value: 2 });
    chai.expect(saved.map((item) => item.referenceID)).to.deep.equal(['math', 'art']);
    chai.expect(saved[0].expiresAt - new Date()).to.be.within(7 * 24 * 3600 * 1000 - 5000, 7 * 24 * 3600 * 1000);
    chai.expect(ResyncSchoolsService.setSchoolHasNotifications.args).to.deep.equal([['school1', _ctx]]);
    chai.expect(ResyncSchoolsService.setSchoolHasNotifications.calledAfter(DbOpsUtils.postAll)).to.equal(true);

    // failures
    ResyncSchoolsService.setSchoolHasNotifications.resolves(fail);
    chai.expect(await ResyncNotificationsService.post(infos, _ctx)).to.deep.equal(fail);
    DbOpsUtils.postAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.post(infos, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * notified together, each object once, to the service that did not get it; in the order of the services that have the
   * changes; each call has its own internal job
   */
  it('should notify the target services', async () => {
    await ResyncNotificationsService.post(
      [
        { referenceServiceName: 'groups', targetServiceName: 'students', referenceID: 'A' },
        { referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' },
        { referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' },
        { referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'art' },
      ],
      _ctx
    );
    ResyncTargetsService.resyncTargetService.onFirstCall().resolves(done(2));

    // call
    const res = await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx);

    // check: schedules 2, students 1
    chai.expect(res).to.deep.equal({ status: 200, value: 3 });
    chai.expect(saved).to.deep.equal([]);
    const classes = { referenceServiceName: 'classes', referenceIDs: ['math', 'art'], previousIDs: [] };
    chai.expect(getServiceCalls('schedules')).to.deep.equal([classes]);
    const groups = { referenceServiceName: 'groups', referenceIDs: ['A'], previousIDs: [] };
    chai.expect(getServiceCalls('students')).to.deep.equal([groups]);
    const [school, innerJob, , ctx] = ResyncTargetsService.resyncTargetService.firstCall.args;
    chai
      .expect([school, innerJob, ctx])
      .to.deep.equal([lockedSchool, { id: 'J1', targetServiceName: 'schedules' }, _ctx]);
    chai.expect(ResyncJobsService.postInternal.args).to.deep.equal([
      ['schedules', _ctx],
      ['students', _ctx],
    ]);
    chai.expect(ResyncSchoolsService.extendSchoolLock.args).to.deep.equal([
      [lockedSchool, _ctx],
      [lockedSchool, _ctx],
    ]);
  }).timeout(10000);

  /**
   * 5000 at a time; an object that got another id before the ones that may ask for its previous id
   */
  it('should notify 5000 at a time, the new ids first', async () => {
    const infos = Array.from({ length: 7500 }, (value, index) => ({
      referenceServiceName: 'students',
      targetServiceName: 'groups',
      referenceID: `student${index}`,
    }));
    await ResyncNotificationsService.post(infos, _ctx);
    const linked = {
      referenceServiceName: 'students',
      targetServiceName: 'groups',
      referenceID: 'new',
      previousID: 'student0',
    };
    await ResyncNotificationsService.post([linked], _ctx);

    await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx);
    const calls = getServiceCalls('groups');
    chai.expect(calls.map(({ referenceIDs }) => referenceIDs.length)).to.deep.equal([1, 5000, 2500]);
    const previousIDs = [{ id: 'new', previousID: 'student0' }];
    chai.expect(calls[0]).to.deep.equal({ referenceServiceName: 'students', referenceIDs: ['new'], previousIDs });
    chai.expect(saved).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a service that fails, or whose job can not be posted, keeps its notifications and is called once; the others are
   * done
   */
  it('should keep the notifications of a service that fails', async () => {
    const infos = ['students', 'schedules'].flatMap((targetServiceName) => [
      { referenceServiceName: 'classes', targetServiceName, referenceID: 'math' },
      { referenceServiceName: 'groups', targetServiceName, referenceID: 'A' },
    ]);
    await ResyncNotificationsService.post(infos, _ctx);
    ResyncTargetsService.resyncTargetService.callsFake(async (school, { targetServiceName }) => {
      return targetServiceName === 'students' ? fail : done(1);
    });
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(fail);
    chai.expect(saved.map((item) => item.targetServiceName)).to.deep.equal(['students', 'students']);
    chai.expect(getServiceCalls('students')).to.have.length(1);
    chai.expect(getServiceCalls('schedules')).to.have.length(2);

    // no job: the service is not called
    ResyncTargetsService.resyncTargetService.resetHistory();
    ResyncJobsService.postInternal.callsFake(async () => fail);
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(fail);
    chai.expect(saved).to.have.length(2);
    chai.expect(ResyncTargetsService.resyncTargetService.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * after a resync of all the references: the ones of its services that were saved before it; the ones saved after its
   * start stay, and the changes of the schools too (they are for the users of all the schools)
   */
  it('should delete the notifications that are not needed anymore', async () => {
    DbOpsUtils.deleteAll.resetBehavior();
    DbOpsUtils.deleteAll.resolves({ status: 200, value: 2 });
    const startedAt = '2026-12-28T10:00:00.000Z';
    const res = await ResyncNotificationsService.deleteAll(['users', 'students'], startedAt, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: 2 });
    chai.expect(DbOpsUtils.deleteAll.firstCall.args[1]).to.deep.equal({
      filter: {
        targetServiceName: { $in: ['users', 'students'] },
        referenceServiceName: { $ne: 'schools' },
        createdTimestamp: { $lt: startedAt },
      },
    });
  }).timeout(10000);

  /**
   * a notification that can not be removed, or read: the work ends (it is done again the next time)
   */
  it('should keep the notifications after a failure of the database', async () => {
    await ResyncNotificationsService.post(
      [{ referenceServiceName: 'classes', targetServiceName: 'schedules', referenceID: 'math' }],
      _ctx
    );
    DbOpsUtils.deleteAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(fail);
    chai.expect(saved).to.have.length(1);
    DbOpsUtils.enumAll.resolves(fail);
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * another process has the school now: nothing more is done
   */
  it('should stop when another process has the school', async () => {
    const infos = ['math', 'art'].map((referenceID) => {
      return { referenceServiceName: 'classes', targetServiceName: 'students', referenceID };
    });
    await ResyncNotificationsService.post(infos, _ctx);
    const taken = { status: 409, error: { message: 'Taken' } };
    ResyncSchoolsService.extendSchoolLock.resolves(taken);
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(taken);
    chai.expect(ResyncTargetsService.resyncTargetService.callCount).to.equal(0);
    chai.expect(saved).to.have.length(2);
  }).timeout(10000);

  /**
   * the schools: only the users service references them, the other services are notified again of the deleted ones,
   * without a job
   */
  it('should notify again the deleted schools', async () => {
    const stubNotify = sinon.stub(ResyncTargetsService, 'notifyDeletedSchools').resolves(done(1));
    const infos = ['jobs', 'users'].map((targetServiceName) => {
      return { referenceServiceName: 'schools', targetServiceName, referenceID: 'A' };
    });
    await ResyncNotificationsService.post(infos, _ctx);
    chai.expect(await ResyncNotificationsService.notifyAllTargetServices(lockedSchool, _ctx)).to.deep.equal(done(2));
    chai.expect(stubNotify.args).to.deep.equal([['jobs', ['A'], _ctx]]);
    chai.expect(ResyncJobsService.postInternal.args).to.deep.equal([['users', _ctx]]);
  }).timeout(10000);
});
