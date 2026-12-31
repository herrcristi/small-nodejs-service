const sinon = require('sinon');
const chai = require('chai');

const EventsRest = require('../../../services/rest/events.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');
const ResyncService = require('../../../services/resync/resync.service.js');
const ResyncReferencesService = require('../../../services/resync/resync.references.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

describe('Resync Service', function () {
  const _ctx = {
    reqID: 'testReq',
    lang: 'en',
    tenantID: 'school1',
    userID: 'admin1',
    username: 'admin@testdomain.test',
  };
  const portalID = SchoolsRest.getPortalSchoolID();
  const fail = { status: 500, error: { message: 'Failed' } };
  const conflict = { status: 409, error: { message: 'Locked' } };
  const lockedSchool = { id: 'school1', lockID: 'L1', failedTargetServicesNames: null };
  const startedAt = '2026-12-28T10:00:00.000Z';
  const result = { status: 200, value: { startedAt, isCancelled: false, failedTargetServicesNames: [] } };
  const doneInfo = { lastResyncTimestamp: startedAt, failedTargetServicesNames: null };
  const targetServicesNames = ['users', 'students'];
  const job = { id: 'job1', innerJobs: [{ id: 'J1' }, { id: 'J2' }] };

  // the works in the background that can go on do it
  const waitNextTurn = () => new Promise((resolve) => setImmediate(resolve));

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(SchoolsRest, 'getOne').resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [] });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves({ status: 201 });
    const locked = { status: 200, value: lockedSchool };
    sinon.stub(ResyncSchoolsService, 'lockSchool').resolves(locked);
    sinon.stub(ResyncSchoolsService, 'lockSchoolForResync').resolves(locked);
    sinon.stub(ResyncSchoolsService, 'lockSchoolForNotifications').resolves(conflict); // nothing was saved meanwhile
    ResyncSchoolsService.lockSchoolForNotifications.onFirstCall().resolves(locked);
    sinon.stub(ResyncSchoolsService, 'unlockSchool').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'postSchoolResync').resolves({ status: 201, value: {} });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsIDs').resolves({ status: 200, value: ['school1'] });
    sinon.stub(ResyncJobsService, 'post').resolves({ status: 201, value: job });
    sinon.stub(ResyncTargetsService, 'getTargetServicesNames').returns(targetServicesNames);
    sinon.stub(ResyncAllService, 'resyncAll').resolves(result);
    sinon.stub(ResyncNotificationsService, 'notifyAllTargetServices').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {
    // the timer as at the start
    await ResyncService.init();
  });

  /**
   * a notification is saved in the school of the request; of a user in each school where it has the role; of a school
   * or a login in the Portal School
   */
  it('should save the notifications by school', async () => {
    const stubSave = sinon.stub(ResyncNotificationsService, 'post').callsFake(async (notifications) => {
      return { status: 201, value: notifications.length };
    });
    const getSaved = async (objInfo) => {
      stubSave.resetHistory();
      const res = await ResyncService.post(objInfo, _ctx);
      chai.expect(res.status).to.equal(201);
      return stubSave.args.map(([notifications, ctx]) => [ctx.tenantID, notifications.map((item) => item.referenceID)]);
    };
    const post = (serviceName, targetServiceName, objs) => ({ serviceName, targetServiceName, objs });

    chai.expect(await getSaved(post('classes', 'students', [{ id: 'math' }]))).to.deep.equal([['school1', ['math']]]);
    const users = [{ id: 'jane', schoolsIDs: ['A', 'B'] }, { id: 'john', schoolsIDs: ['B'] }, { id: 'mary' }];
    chai.expect(await getSaved(post('users', 'students', users))).to.deep.equal([
      ['A', ['jane']],
      ['B', ['jane', 'john']],
    ]);
    chai
      .expect(await getSaved(post('users', 'users-auth', users)))
      .to.deep.equal([[portalID, ['jane', 'john', 'mary']]]);
    chai.expect(await getSaved(post('schools', 'jobs', [{ id: 'A' }]))).to.deep.equal([[portalID, ['A']]]);

    // the previous id
    await getSaved(post('students', 'groups', [{ id: 'new', previousID: 'old' }]));
    const notification = {
      referenceServiceName: 'students',
      targetServiceName: 'groups',
      referenceID: 'new',
      previousID: 'old',
    };
    chai.expect(stubSave.firstCall.args[0]).to.deep.equal([notification]);

    // a school fails: the next one is still done
    stubSave.resetHistory();
    stubSave.onFirstCall().resolves(fail);
    chai.expect(await ResyncService.post(post('users', 'students', users), _ctx)).to.deep.equal(fail);
    chai.expect(stubSave.callCount).to.equal(2);

    // not valid
    chai.expect((await ResyncService.post(post('classes', 'students', []), _ctx)).status).to.equal(400);

    // only a known service is called: another name, or an address, is refused and nothing is saved
    stubSave.resetHistory();
    for (const name of ['jobs', 'unknown', 'http://localhost/', { $ne: null }, undefined]) {
      const res = await ResyncService.post(post('classes', name, [{ id: 'math' }]), _ctx);
      chai.expect(res.status, `${name}`).to.equal(400);
    }
    chai.expect(stubSave.callCount).to.equal(0);
    await waitNextTurn(); // the execution of the saved ones
  }).timeout(10000);

  /**
   * a received change is executed as soon as it is saved, and the service that has it is answered before; again when
   * another one was saved meanwhile; what could not be saved is not executed
   */
  it('should execute a change right after it is saved', async () => {
    const stubSave = sinon.stub(ResyncNotificationsService, 'post').resolves({ status: 201, value: 1 });
    const { lockSchoolForNotifications } = ResyncSchoolsService;
    const { notifyAllTargetServices } = ResyncNotificationsService;
    const classes = { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] };
    const schools = { serviceName: 'schools', targetServiceName: 'users', objs: [{ id: 'A' }] };

    // the users of the school A are updated, the answer does not wait for them
    let endNotify = null;
    notifyAllTargetServices.onFirstCall().returns(new Promise((resolve) => (endNotify = resolve)));
    lockSchoolForNotifications.onSecondCall().resolves({ status: 200, value: lockedSchool });
    chai.expect(await ResyncService.post(schools, _ctx)).to.deep.equal({ status: 201, value: 1 });
    await waitNextTurn();
    chai.expect(lockSchoolForNotifications.args.map(([id]) => id)).to.deep.equal([portalID]);
    chai.expect(stubSave.calledBefore(lockSchoolForNotifications)).to.equal(true);

    // another school was saved meanwhile: it is done right after, then there is nothing more
    endNotify({ status: 200, value: 5 });
    await waitNextTurn();
    chai.expect(notifyAllTargetServices.callCount).to.equal(2);
    chai.expect(lockSchoolForNotifications.callCount).to.equal(3);

    // a class: in the school of the request
    chai.expect((await ResyncService.post(classes, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(lockSchoolForNotifications.lastCall.args[0]).to.equal('school1');
    chai.expect(lockSchoolForNotifications.callCount).to.equal(4);

    // it was not saved
    stubSave.resolves(fail);
    chai.expect(await ResyncService.post(schools, _ctx)).to.deep.equal(fail);
    await waitNextTurn();
    chai.expect(lockSchoolForNotifications.callCount).to.equal(4);
  }).timeout(10000);

  /**
   * the execution queue: at most MaxRunningQueueEntries at the same time, the next ones in their order; a school that already
   * waits is not added again; the timer puts its works in the same queue
   */
  it('should execute the entries of the queue some at a time', async () => {
    sinon.stub(ResyncConstants, 'MaxRunningQueueEntries').value(2);
    sinon.stub(ResyncNotificationsService, 'post').resolves({ status: 201, value: 1 });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsWithNotifications').resolves({ status: 200, value: [{ id: 'E' }] });

    // stub: the work on a school ends when the test says it
    const { lockSchoolForNotifications } = ResyncSchoolsService;
    const ends = {};
    lockSchoolForNotifications.reset();
    lockSchoolForNotifications.callsFake((id) => new Promise((resolve) => (ends[id] = () => resolve(conflict))));
    const getExecuted = () => lockSchoolForNotifications.args.map(([id]) => id);
    const post = async (id) => {
      const change = { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] };
      await ResyncService.post(change, { ..._ctx, tenantID: id });
    };

    // two are executed, the other ones wait; C is there once
    for (const id of ['A', 'B', 'C', 'D', 'C']) {
      await post(id);
    }
    chai.expect(getExecuted()).to.deep.equal(['A', 'B']);

    // the timer: its entry waits too, after the others
    let isTimerDone = false;
    const timerWork = ResyncService.notifyAllSchools().then(() => (isTimerDone = true));
    await waitNextTurn();
    chai.expect(getExecuted()).to.deep.equal(['A', 'B']);

    // each one that ends starts the next one
    const allExecuted = ['A', 'B', 'C', 'D', 'E'];
    for (const [index, id] of ['B', 'A', 'C', 'D'].entries()) {
      ends[id]();
      await waitNextTurn();
      chai.expect(getExecuted(), id).to.deep.equal(allExecuted.slice(0, 3 + index));
    }
    chai.expect(isTimerDone).to.equal(false);
    ends.E();
    await timerWork;

    // C again: it does not wait anymore, so it is a new entry
    await post('C');
    chai.expect(getExecuted()).to.deep.equal([...allExecuted, 'C']);
    ends.C();
    await waitNextTurn();
  }).timeout(10000);

  /**
   * a resync asked by an admin: it answers before the work, with its job and an event that names who asked
   */
  it('should start the resync of a school', async () => {
    let endResync = null;
    ResyncAllService.resyncAll.returns(new Promise((resolve) => (endResync = resolve)));

    // call
    const res = await ResyncService.resyncOneSchool('school1', _ctx);

    // check: answered, the work still runs
    chai.expect(res).to.deep.equal({ status: 202, value: { id: 'school1', jobID: 'job1' } });
    chai.expect(ResyncSchoolsService.unlockSchool.callCount).to.equal(0);
    const school = { id: 'school1', name: 'North' };
    chai.expect(ResyncJobsService.post.args).to.deep.equal([[school, targetServicesNames, _ctx]]);
    const target = { id: 'school1', name: 'North', type: 'resync' };
    chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'start', target, {}, _ctx]]);

    // the work is of the school, nobody is logged in
    chai.expect(ResyncTargetsService.getTargetServicesNames.firstCall.args[0]).to.include({ tenantID: 'school1' });
    const [workSchool, workJob, workCtx] = ResyncAllService.resyncAll.firstCall.args;
    chai.expect([workSchool, workJob]).to.deep.equal([lockedSchool, job]);
    chai.expect(workCtx).to.include({ tenantID: 'school1', userID: 'resync', username: 'resync' });
    chai.expect(ResyncSchoolsService.lockSchoolForNotifications.callCount).to.equal(0);
    endResync(result);
    await waitNextTurn();

    // unlocked with the time of this resync, then notified for what was saved meanwhile
    chai.expect(ResyncSchoolsService.unlockSchool.firstCall.args).to.deep.equal([lockedSchool, doneInfo, workCtx]);
    chai
      .expect(ResyncSchoolsService.lockSchoolForNotifications.calledAfter(ResyncSchoolsService.unlockSchool))
      .to.equal(true);
    chai.expect(ResyncNotificationsService.notifyAllTargetServices.args).to.deep.equal([[lockedSchool, workCtx]]);

    // the work throws: only logged
    ResyncAllService.resyncAll.rejects(new Error('Stopped'));
    chai.expect((await ResyncService.resyncOneSchool('school1', _ctx)).status).to.equal(202);
  }).timeout(10000);

  /**
   * a resync that can not start: an unknown school, a school that is locked by another work, no job
   */
  it('should refuse the resync that can not start', async () => {
    // the first resync of the school: it gets its record
    const notFound = { status: 404, error: { message: 'Not found' } };
    ResyncSchoolsService.lockSchool.onFirstCall().resolves(notFound);
    chai.expect((await ResyncService.resyncOneSchool('school1', _ctx)).status).to.equal(202);
    chai.expect(ResyncSchoolsService.postSchoolResync.callCount).to.equal(1);
    chai.expect(ResyncSchoolsService.lockSchool.args.map(([id]) => id)).to.deep.equal(['school1', 'school1']);

    ResyncJobsService.post.resetHistory();
    ResyncSchoolsService.lockSchool.resolves(conflict);
    const res = await ResyncService.resyncOneSchool('school1', _ctx);
    const msg = 'The resync of this school is already in progress';
    chai.expect([res.status, res.error.message]).to.deep.equal([409, msg]);
    ResyncSchoolsService.lockSchool.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    ResyncSchoolsService.lockSchool.resolves(notFound);
    ResyncSchoolsService.postSchoolResync.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);

    // an unknown school is not locked
    ResyncSchoolsService.lockSchool.resetHistory();
    SchoolsRest.getOne.resolves(notFound);
    chai.expect(await ResyncService.resyncOneSchool('unknown', _ctx)).to.deep.equal(notFound);
    chai.expect(ResyncSchoolsService.lockSchool.callCount).to.equal(0);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    // the jobs service does not answer: nothing is done, the school is unlocked
    SchoolsRest.getOne.resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    ResyncSchoolsService.lockSchool.reset();
    ResyncSchoolsService.lockSchool.resolves({ status: 200, value: lockedSchool });
    ResyncJobsService.post.resolves(fail);
    ResyncSchoolsService.unlockSchool.resetHistory();
    ResyncAllService.resyncAll.resetHistory();
    EventsRest.raiseEventForObject.resetHistory();
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    chai.expect(ResyncSchoolsService.unlockSchool.args).to.deep.equal([[lockedSchool, {}, _ctx]]);
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the saved notifications of the schools; a school that another process locked is left to it, and one that fails has
   * notifications for the next time
   */
  it('should notify all the schools with saved notifications', async () => {
    const schools = ['A', 'B', 'C', 'D'].map((id) => ({ id }));
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsWithNotifications').resolves({ status: 200, value: schools });
    const lockedIDs = new Set(['B']); // B: another process works on it
    ResyncSchoolsService.lockSchoolForNotifications.reset();
    ResyncSchoolsService.lockSchoolForNotifications.callsFake(async (id) => {
      if (lockedIDs.has(id)) {
        return conflict;
      }
      lockedIDs.add(id);
      return { status: 200, value: lockedSchool };
    });
    const { notifyAllTargetServices } = ResyncNotificationsService;
    notifyAllTargetServices.onSecondCall().resolves(fail);
    notifyAllTargetServices.onThirdCall().rejects(new Error('Stopped'));

    // call: the first failure is returned, all of them are done
    chai.expect(await ResyncService.notifyAllSchools()).to.deep.equal(fail);
    chai
      .expect(ResyncSchoolsService.lockSchoolForNotifications.args.map(([id]) => id))
      .to.deep.equal(['A', 'A', 'B', 'C', 'D']); // A: again, nothing was saved meanwhile
    chai.expect(notifyAllTargetServices.args.map(([, ctx]) => ctx.tenantID)).to.deep.equal(['A', 'C', 'D']);

    // the last one was stopped in the middle: its lock expires
    const results = ResyncSchoolsService.unlockSchool.args.map(([, item]) => item);
    chai.expect(results).to.deep.equal([{}, { hasNotifications: true }]);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    // a school of another process, or that was just deleted, is not a failure
    ResyncSchoolsService.getAllSchoolsWithNotifications.resolves({ status: 200, value: [{ id: 'B' }] });
    for (const status of [409, 404]) {
      ResyncSchoolsService.lockSchoolForNotifications.resolves({ status, error: { message: 'Not locked' } });
      chai.expect(await ResyncService.notifyAllSchools()).to.deep.equal({ status: 200, value: 1 });
    }
    ResyncSchoolsService.lockSchoolForNotifications.resolves(fail);
    chai.expect(await ResyncService.notifyAllSchools()).to.deep.equal(fail);

    ResyncSchoolsService.getAllSchoolsWithNotifications.resolves(fail);
    chai.expect(await ResyncService.notifyAllSchools()).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the regular resync: every school has a record, a deleted one loses it (only when the primary does not have it
   * either)
   */
  it('should resync the schools whose time has come and follow the list of the schools', async () => {
    const schools = [
      { id: 'A', name: 'A' },
      { id: 'B', name: 'B' },
    ];
    SchoolsRest.getAll.resolves({ status: 200, value: schools });
    ResyncSchoolsService.getAllSchoolsIDs.resolves({ status: 200, value: ['A', 'new', 'deleted'] });
    SchoolsRest.getAllByIDs.resolves({ status: 200, value: [{ id: 'new', name: 'New' }] });
    const stubDrop = sinon.stub(ResyncDatabase, 'drop').resolves({ status: 200, value: true });
    const stubDelete = sinon.stub(ResyncSchoolsService, 'deleteSchoolResync').resolves({ status: 200, value: true });
    const toResync = [{ id: 'A' }, { id: 'new' }, { id: 'deleted' }];
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves({ status: 200, value: toResync });
    ResyncSchoolsService.lockSchoolForResync.onFirstCall().resolves(conflict);

    // call
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 2 });

    // check
    chai.expect(ResyncSchoolsService.postSchoolResync.args.map(([id]) => id)).to.deep.equal(['B']);
    chai.expect(stubDrop.args.map(([ctx]) => ctx.tenantID)).to.deep.equal(['deleted']);
    chai.expect(stubDelete.args.map(([id]) => id)).to.deep.equal(['deleted']);
    chai.expect(ResyncSchoolsService.lockSchoolForResync.args.map(([id]) => id)).to.deep.equal(['A', 'new']);
    chai.expect(ResyncJobsService.post.args.map(([school]) => school.id)).to.deep.equal(['new']);
    const [, names, ctx, options] = ResyncJobsService.post.firstCall.args;
    chai.expect([names, options]).to.deep.equal([targetServicesNames, { isInternal: false }]);
    chai.expect(ctx).to.include({ tenantID: 'new', userID: 'resync' });
    chai.expect(ResyncSchoolsService.unlockSchool.firstCall.args[1]).to.deep.equal(doneInfo);

    // no job: the school is unlocked, its time did not change
    ResyncAllService.resyncAll.resetHistory();
    ResyncJobsService.post.resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    chai.expect(ResyncSchoolsService.unlockSchool.lastCall.args[1]).to.deep.equal({});

    // a failure of the database, not another process
    ResyncSchoolsService.lockSchoolForResync.resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);

    // failures: nothing is removed when the schools can not be read
    stubDrop.resetHistory();
    ResyncSchoolsService.getAllSchoolsToResync.resolves(fail);
    SchoolsRest.getAllByIDs.resolves({ status: 200, value: [{ id: 'new' }, { id: 'deleted' }] });
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    for (const stub of [SchoolsRest.getAllByIDs, SchoolsRest.getAll, ResyncSchoolsService.getAllSchoolsIDs]) {
      stub.resolves(fail);
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    }
    chai.expect(stubDrop.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a regular resync that failed: the next time only the services that failed, and the admins do not see these jobs; a
   * service that is not in the list anymore is not called, then all of them are
   */
  it('should call again only the services that failed', async () => {
    SchoolsRest.getAll.resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves({ status: 200, value: [{ id: 'school1' }] });
    const calls = [
      [['students'], ['students'], true],
      [['students', 'renamed'], ['students'], true],
      [['renamed'], targetServicesNames, false],
      [null, targetServicesNames, false],
    ];
    for (const [failedTargetServicesNames, names, isInternal] of calls) {
      ResyncSchoolsService.lockSchoolForResync.resolves({
        status: 200,
        value: { ...lockedSchool, failedTargetServicesNames },
      });
      await ResyncService.resyncAllSchools();
      const [, postedNames, , options] = ResyncJobsService.post.lastCall.args;
      chai.expect([postedNames, options]).to.deep.equal([names, { isInternal }]);
    }
  }).timeout(10000);

  /**
   * what a resync changes in the record of the school: a regular one that failed is done again, only by the services
   * that failed; one that an admin asked for is not, when it failed or was cancelled
   */
  it('should do again only a regular resync', async () => {
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves({ status: 200, value: [{ id: 'school1' }] });
    const failedResult = { status: 200, value: { ...result.value, failedTargetServicesNames: ['students'] } };
    const cancelledResult = { status: 200, value: { ...result.value, isCancelled: true } };
    const cases = [
      { ofResync: result, regular: doneInfo, asked: doneInfo },
      { ofResync: failedResult, regular: { failedTargetServicesNames: ['students'] }, asked: {} },
      { ofResync: cancelledResult, regular: doneInfo, asked: {} },
    ];
    for (const { ofResync, regular, asked } of cases) {
      ResyncAllService.resyncAll.resolves(ofResync);
      const isFailed = ofResync === failedResult;

      ResyncSchoolsService.unlockSchool.resetHistory();
      chai.expect((await ResyncService.resyncAllSchools()).status).to.equal(isFailed ? 500 : 200);
      chai.expect(ResyncSchoolsService.unlockSchool.firstCall.args[1]).to.deep.equal(regular);

      ResyncSchoolsService.unlockSchool.resetHistory();
      chai.expect((await ResyncService.resyncOneSchool('school1', _ctx)).status).to.equal(202);
      await waitNextTurn();
      chai.expect(ResyncSchoolsService.unlockSchool.firstCall.args[1]).to.deep.equal(asked);
    }
  }).timeout(10000);

  /**
   * the timer: every minute after the end of the works, or 3 minutes after a failure
   */
  it('should do the regular works with a timer', async () => {
    const { TimerInterval, TimerRetryInterval } = ResyncConstants;
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true });
    const none = { status: 200, value: [] };
    const stubNotify = sinon.stub(ResyncSchoolsService, 'getAllSchoolsWithNotifications').resolves(none);
    const stubResync = sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves(none);
    const wait = async (time) => {
      clock.tick(time);
      await waitNextTurn();
      return [stubNotify.callCount, stubResync.callCount];
    };

    // once, also when it is started again
    await ResyncService.init();
    await ResyncService.init();
    chai.expect(await wait(TimerInterval - 1)).to.deep.equal([0, 0]);
    chai.expect(await wait(1)).to.deep.equal([1, 1]);

    // the notifications still run: nothing is started again
    let end = null;
    stubNotify.returns(new Promise((resolve) => (end = resolve)));
    chai.expect(await wait(TimerInterval)).to.deep.equal([2, 1]);
    chai.expect(await wait(TimerRetryInterval)).to.deep.equal([2, 1]);

    // they failed: the resync is still done, and the next time is in 3 minutes
    end(fail);
    chai.expect(await wait(0)).to.deep.equal([2, 2]);
    stubNotify.resolves(none);
    chai.expect(await wait(TimerRetryInterval - 1)).to.deep.equal([2, 2]);
    chai.expect(await wait(1)).to.deep.equal([3, 3]);

    // the resync fails, or throws
    stubResync.onCall(3).resolves(fail);
    stubResync.onCall(4).rejects(new Error('Stopped'));
    chai.expect(await wait(TimerInterval)).to.deep.equal([4, 4]);
    for (const count of [5, 6]) {
      chai.expect(await wait(TimerInterval)).to.deep.equal([count - 1, count - 1]);
      chai.expect(await wait(TimerRetryInterval - TimerInterval)).to.deep.equal([count, count]);
    }

    // everything is done: every minute
    chai.expect(await wait(TimerInterval)).to.deep.equal([7, 7]);
  }).timeout(10000);

  describe('all the schools', function () {
    const schools = ['North', 'South', 'East'].map((name) => ({ id: name.toLowerCase(), name }));

    beforeEach(async function () {
      SchoolsRest.getAll.resolves({ status: 200, value: schools });
      SchoolsRest.getOne.callsFake(async (id) => ({ status: 200, value: schools.find((school) => school.id === id) }));
      ResyncSchoolsService.lockSchool.callsFake(async (id) => ({ status: 200, value: { ...lockedSchool, id } }));
      sinon.stub(ResyncJobsService, 'isAllSchoolsJobInProgress').resolves({ status: 200, value: false });
      sinon.stub(ResyncJobsService, 'postAllSchools').callsFake(async (schoolsOfPart, part) => {
        const schoolsJobs = schoolsOfPart.map(({ id }) => ({ id: `job of ${id}`, schoolID: id, innerJobs: [] }));
        return { status: 201, value: { id: `job${part}`, schoolsJobs } };
      });
      sinon.stub(ResyncJobsService, 'endSchoolJob').resolves();
      sinon.stub(ResyncJobsService, 'endAll').resolves();
    });
    const getDoneSchools = () => ResyncAllService.resyncAll.args.map(([school]) => school.id);

    // the works of the three schools
    const waitSchools = async () => {
      for (let i = 0; i < 10; i++) {
        await waitNextTurn();
      }
    };
    const resyncAllSchools = async () => {
      const res = await ResyncService.startResyncAllSchools(_ctx);
      await waitSchools();
      return res;
    };

    /**
     * it answers before the work, with its job and an event; the schools are done one after the other, each one with its
     * own inner job
     */
    it('should resync the schools one after the other', async () => {
      let endResync = null;
      ResyncAllService.resyncAll.onFirstCall().returns(new Promise((resolve) => (endResync = resolve)));

      chai.expect(await resyncAllSchools()).to.deep.equal({ status: 202, value: { jobID: 'job1' } });
      const target = { id: 'school1', name: 'school1', type: 'resync' };
      chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'startall', target, {}, _ctx]]);
      chai.expect(ResyncAllService.resyncAll.callCount).to.equal(1);

      endResync(result);
      await waitSchools();
      const done = ResyncAllService.resyncAll.args.map(([school, , ctx]) => [school.id, ctx.tenantID]);
      chai.expect(done).to.deep.equal(schools.map(({ id }) => [id, id]));

      // one job, with all the schools and their target services
      const schoolsOfPart = schools.map((school) => ({ ...school, targetServicesNames }));
      chai.expect(ResyncJobsService.postAllSchools.args).to.deep.equal([[schoolsOfPart, 1, 1, _ctx]]);
      const jobs = ResyncAllService.resyncAll.args.map(([, schoolJob]) => schoolJob.id);
      chai.expect(jobs).to.deep.equal(['job of north', 'job of south', 'job of east']);
      chai.expect(ResyncJobsService.post.callCount).to.equal(0);
      chai.expect(ResyncJobsService.endSchoolJob.callCount).to.equal(0);
    }).timeout(10000);

    /**
     * a job has at most MaxInnerJobs schools: the next part has its own job, posted after the end of the previous one
     */
    it('should do very many schools in several parts', async () => {
      sinon.stub(JobsRest.Constants, 'MaxInnerJobs').value(2);
      let endResync = null;
      ResyncAllService.resyncAll.onSecondCall().returns(new Promise((resolve) => (endResync = resolve)));
      const getParts = () => {
        return ResyncJobsService.postAllSchools.args.map(([items, ...part]) => [items.map(({ id }) => id), ...part]);
      };

      chai.expect(await resyncAllSchools()).to.deep.equal({ status: 202, value: { jobID: 'job1' } });
      chai.expect(getParts()).to.deep.equal([[['north', 'south'], 1, 2, _ctx]]);

      endResync(result);
      await waitSchools();
      chai.expect(getParts()[1]).to.deep.equal([['east'], 2, 2, _ctx]);
      chai.expect(getDoneSchools()).to.deep.equal(['north', 'south', 'east']);

      // the job of the next part is not created: it stops
      ResyncJobsService.postAllSchools.onCall(3).resolves(fail);
      await resyncAllSchools();
      chai.expect(getDoneSchools().slice(3)).to.deep.equal(['north', 'south']);
    }).timeout(10000);

    /**
     * a school that fails is not done again, and the next ones are still done; a school that can not start has its job
     * ended, with the reason
     */
    it('should go on after the schools that failed', async () => {
      const failed = { status: 200, value: { ...result.value, failedTargetServicesNames: ['students'] } };
      ResyncAllService.resyncAll.onFirstCall().resolves(failed);
      SchoolsRest.getOne.withArgs('south').resolves({ status: 404, error: { message: 'Not found' } });
      const getEndedSchools = () => {
        return ResyncJobsService.endSchoolJob.args.map(([{ schoolID }, status]) => [schoolID, status]);
      };
      await resyncAllSchools();
      chai.expect(getDoneSchools()).to.deep.equal(['north', 'east']);
      chai.expect(getEndedSchools()).to.deep.equal([['south', 404]]);
      chai.expect(ResyncSchoolsService.unlockSchool.firstCall.args[1]).to.deep.equal({}); // its regular one is not changed

      // locked by another resync, not read, thrown
      ResyncJobsService.endSchoolJob.resetHistory();
      ResyncSchoolsService.lockSchool.withArgs('north').resolves(conflict);
      SchoolsRest.getOne.withArgs('south').resolves(fail);
      SchoolsRest.getOne.withArgs('east').rejects(new Error('Stopped'));
      await resyncAllSchools();
      chai.expect(getEndedSchools()).to.deep.equal([
        ['north', 409],
        ['south', 500],
        ['east', 500],
      ]);

      // the work itself throws: the inner jobs of the school are ended
      SchoolsRest.getOne.withArgs('south').resolves({ status: 200, value: schools[1] });
      ResyncAllService.resyncAll.rejects(new Error('Stopped'));
      await resyncAllSchools();
      chai.expect(ResyncJobsService.endAll.args).to.deep.equal([[[], 'failed']]);
    }).timeout(10000);

    /**
     * the job is cancelled: the next schools are not done
     */
    it('should stop when its job is cancelled', async () => {
      ResyncAllService.resyncAll
        .onSecondCall()
        .resolves({ status: 200, value: { ...result.value, isCancelled: true } });
      await resyncAllSchools();
      chai.expect(getDoneSchools()).to.deep.equal(['north', 'south']);
      chai.expect(ResyncJobsService.postAllSchools.callCount).to.equal(1);
    }).timeout(10000);

    /**
     * it can not start: another one is in progress, the schools can not be read, no job
     */
    it('should refuse the resync that can not start', async () => {
      ResyncJobsService.postAllSchools.resolves(fail);
      chai.expect(await resyncAllSchools()).to.deep.equal(fail);
      SchoolsRest.getAll.resolves(fail);
      chai.expect(await resyncAllSchools()).to.deep.equal(fail);
      ResyncJobsService.postAllSchools.resetHistory();
      ResyncJobsService.isAllSchoolsJobInProgress.resolves({ status: 200, value: true });
      const res = await resyncAllSchools();
      const msg = 'The resync of all the schools is already in progress';
      chai.expect([res.status, res.error.message]).to.deep.equal([409, msg]);
      ResyncJobsService.isAllSchoolsJobInProgress.resolves(fail);
      chai.expect(await resyncAllSchools()).to.deep.equal(fail);

      chai.expect(ResyncJobsService.postAllSchools.callCount).to.equal(0);
      chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
      chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    }).timeout(10000);
  });

  /**
   * a notification of another service than the schools is not for it
   */
  it('should ignore the other notifications', async () => {
    const res = await ResyncReferencesService.notification({ serviceName: 'classes', removed: [{ id: 'math' }] }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: false });
    chai.expect((await ResyncReferencesService.notification({ removed: [] }, _ctx)).status).to.equal(400);

    // its record can not be removed: the failure is returned (the regular resync does it again)
    sinon.stub(ResyncDatabase, 'drop').resolves({ status: 200, value: true });
    sinon.stub(ResyncSchoolsService, 'deleteSchoolResync').resolves(fail);
    const notification = { serviceName: 'schools', removed: [{ id: 'school1' }] };
    chai.expect(await ResyncReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
