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

const TestsUtils = require('../../tests.utils.js');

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
  const lockedSchool = { id: 'school1', lockID: 'L1' };
  const startedAt = '2026-12-28T10:00:00.000Z';
  const targetServicesNames = ['users', 'students'];
  const job = { id: 'job1', innerJobs: [{ id: 'J1' }, { id: 'J2' }] };

  // the schools that wait for their resync, as the database has them: each one is there until its work locks it
  let waitingIDs = [];

  // the works in the background that can go on do it
  const waitNextTurn = () => new Promise((resolve) => setImmediate(resolve));

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(SchoolsRest, 'getOne').resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [] });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves({ status: 201 });
    const locked = { status: 200, value: lockedSchool };
    sinon.stub(ResyncSchoolsService, 'lockSchoolForNotifications').resolves(conflict); // nothing was saved meanwhile
    ResyncSchoolsService.lockSchoolForNotifications.onFirstCall().resolves(locked);
    waitingIDs = [];
    sinon.stub(ResyncSchoolsService, 'lockSchoolForResync').callsFake(async (id) => {
      if (!waitingIDs.includes(id)) {
        return conflict;
      }
      waitingIDs = waitingIDs.filter((waitingID) => waitingID !== id);
      return { status: 200, value: { ...lockedSchool, id } };
    });
    sinon.stub(ResyncSchoolsService, 'isSchoolWaitingForResync').resolves({ status: 200, value: false });
    sinon.stub(ResyncSchoolsService, 'getNextSchoolWaitingForResync').callsFake(async (triedSchoolsIDs) => {
      const id = waitingIDs.find((waitingID) => !triedSchoolsIDs.includes(waitingID));
      return { status: 200, value: id ? { id } : null };
    });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves({ status: 200, value: [] });
    sinon.stub(ResyncSchoolsService, 'startSchoolRegularResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'undoSchoolRegularResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'unlockSchool').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'postSchoolResync').resolves({ status: 201, value: {} });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsIDs').resolves({ status: 200, value: ['school1'] });
    sinon.stub(ResyncJobsService, 'post').resolves({ status: 201, value: job });
    sinon.stub(ResyncJobsService, 'endAll').resolves();
    sinon.stub(ResyncTargetsService, 'getTargetServicesNames').returns(targetServicesNames);
    sinon.stub(ResyncAllService, 'isInProgress').resolves({ status: 200, value: false });
    sinon.stub(ResyncAllService, 'post').callsFake(async (innerJobs, options, ctx) => {
      waitingIDs.push(ctx.tenantID);
      return { status: 201, value: innerJobs.length };
    });
    sinon.stub(ResyncAllService, 'resyncAll').resolves({ status: 200, value: startedAt });
    sinon.stub(ResyncAllService, 'endAllJobs').resolves({ status: 200, value: 0 });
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
   * the execution queue: at most MaxRunningQueueEntries at the same time, the next ones in their order; a school that
   * already waits is not added again; the timer puts its works in the same queue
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
   * a resync asked by an admin: it is saved, and it answers before the work, with its job and an event that names who
   * asked
   */
  it('should start the resync of a school', async () => {
    let endResync = null;
    ResyncAllService.resyncAll.returns(new Promise((resolve) => (endResync = resolve)));

    // call
    const res = await ResyncService.resyncOneSchool('school1', _ctx);
    await waitNextTurn();

    // check: answered, the work still runs
    chai.expect(res).to.deep.equal({ status: 202, value: { id: 'school1', jobID: 'job1' } });
    chai.expect(ResyncSchoolsService.unlockSchool.callCount).to.equal(0);
    const school = { id: 'school1', name: 'North' };
    chai.expect(ResyncJobsService.post.args).to.deep.equal([[school, targetServicesNames, _ctx]]);
    const target = { id: 'school1', name: 'North', type: 'resync' };
    chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'start', target, {}, _ctx]]);

    // it was saved before the work, in the school; the work is of the school, nobody is logged in
    const [innerJobs, options, workCtx] = ResyncAllService.post.firstCall.args;
    chai.expect([innerJobs, options]).to.deep.equal([job.innerJobs, { isRegular: false }]);
    chai.expect(workCtx).to.include({ tenantID: 'school1', userID: 'resync', username: 'resync' });
    const { lockSchoolForResync, unlockSchool } = ResyncSchoolsService;
    chai.expect(ResyncAllService.post.calledBefore(lockSchoolForResync)).to.equal(true);
    chai.expect(ResyncAllService.resyncAll.args).to.deep.equal([[lockedSchool, workCtx]]);
    const { notifyAllTargetServices } = ResyncNotificationsService;
    chai.expect(notifyAllTargetServices.callCount).to.equal(0);

    // then its notifications, and it is unlocked with the time of this resync; again, until nothing is saved
    endResync({ status: 200, value: startedAt });
    await waitNextTurn();
    chai.expect(notifyAllTargetServices.args).to.deep.equal([[lockedSchool, workCtx]]);
    chai.expect(unlockSchool.args).to.deep.equal([[lockedSchool, { lastResyncTimestamp: startedAt }, workCtx]]);
    chai.expect(lockSchoolForResync.callCount).to.equal(2);

    // the work throws: only logged
    ResyncAllService.resyncAll.rejects(new Error('Stopped'));
    chai.expect((await ResyncService.resyncOneSchool('school1', _ctx)).status).to.equal(202);
    await waitNextTurn();
    chai.expect(unlockSchool.callCount).to.equal(1); // its lock expires
  }).timeout(10000);

  /**
   * a resync that can not start: an unknown school, a school that already has one, no job, it is not saved
   */
  it('should refuse the resync that can not start', async () => {
    ResyncAllService.isInProgress.resolves({ status: 200, value: true });
    const res = await ResyncService.resyncOneSchool('school1', _ctx);
    const msg = 'The resync of this school is already in progress';
    chai.expect([res.status, res.error.message]).to.deep.equal([409, msg]);
    ResyncAllService.isInProgress.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    const notFound = { status: 404, error: { message: 'Not found' } };
    SchoolsRest.getOne.resolves(notFound);
    chai.expect(await ResyncService.resyncOneSchool('unknown', _ctx)).to.deep.equal(notFound);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    // the jobs service does not answer: nothing is saved
    SchoolsRest.getOne.resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    ResyncAllService.isInProgress.resolves({ status: 200, value: false });
    ResyncJobsService.post.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    chai.expect(ResyncAllService.post.callCount).to.equal(0);

    // it can not be saved: its job is ended
    ResyncJobsService.post.resolves({ status: 201, value: job });
    ResyncAllService.post.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    chai.expect(ResyncJobsService.endAll.args).to.deep.equal([[job.innerJobs, 'failed']]);

    await waitNextTurn();
    chai.expect(ResyncSchoolsService.lockSchoolForResync.callCount).to.equal(0);
    chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the notifications of the school are done at that moment: its resync waits for their end; it does not wait for
   * another process that has taken the resync itself
   */
  it('should wait for the notifications of the school', async () => {
    sinon.stub(ResyncConstants, 'LockRetryInterval').value(1);
    const { lockSchoolForResync, isSchoolWaitingForResync } = ResyncSchoolsService;
    lockSchoolForResync.onFirstCall().resolves(conflict);
    lockSchoolForResync.onSecondCall().resolves(conflict);
    isSchoolWaitingForResync.onFirstCall().resolves({ status: 200, value: true });
    isSchoolWaitingForResync.onSecondCall().resolves({ status: 200, value: true });
    await ResyncService.resyncOneSchool('school1', _ctx);
    await TestsUtils.waitUntil(async () => chai.expect(lockSchoolForResync.callCount).to.equal(4));
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(1);

    // taken by another process, or the database does not answer
    for (const isWaiting of [{ status: 200, value: false }, fail]) {
      lockSchoolForResync.resetHistory();
      lockSchoolForResync.onFirstCall().resolves(conflict);
      isSchoolWaitingForResync.resolves(isWaiting);
      await ResyncService.resyncOneSchool('school1', _ctx);
      await waitNextTurn();
      chai.expect(lockSchoolForResync.callCount).to.equal(1);
    }
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a change is received while the school waits for its resync, as one of all the schools: only the change is done, the
   * resync still waits for its turn
   */
  it('should not start a resync that waits with a received change', async () => {
    waitingIDs = ['school1'];
    sinon.stub(ResyncNotificationsService, 'post').resolves({ status: 201, value: 1 });
    const change = { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] };
    chai.expect((await ResyncService.post(change, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(ResyncNotificationsService.notifyAllTargetServices.callCount).to.equal(1);
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    chai.expect(waitingIDs).to.deep.equal(['school1']);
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
    const lastResyncTimestamp = '2026-12-01T10:00:00.000Z';
    const toResync = ['A', 'new', 'deleted'].map((id) => ({ id, lastResyncTimestamp }));
    ResyncSchoolsService.getAllSchoolsToResync.resolves({ status: 200, value: toResync });
    ResyncSchoolsService.startSchoolRegularResync.onFirstCall().resolves(conflict); // another process has saved it

    // call
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 1 });

    // check: the records
    chai.expect(ResyncSchoolsService.postSchoolResync.args.map(([id]) => id)).to.deep.equal(['B']);
    chai.expect(ResyncAllService.endAllJobs.args.map(([ctx]) => ctx.tenantID)).to.deep.equal(['deleted']);
    chai.expect(ResyncAllService.endAllJobs.calledBefore(stubDrop)).to.equal(true);
    chai.expect(stubDrop.args.map(([ctx]) => ctx.tenantID)).to.deep.equal(['deleted']);
    chai.expect(stubDelete.args.map(([id]) => id)).to.deep.equal(['deleted']);

    // check: the regular one is saved, with its job in the school, then it is done
    chai.expect(ResyncSchoolsService.startSchoolRegularResync.args.map(([id]) => id)).to.deep.equal(['A', 'new']);
    const [[school, names, ctx], ...otherJobs] = ResyncJobsService.post.args;
    chai.expect([school, names, otherJobs]).to.deep.equal([{ id: 'new', name: 'New' }, targetServicesNames, []]);
    chai.expect(ctx).to.include({ tenantID: 'new', userID: 'resync' });
    chai.expect(ResyncAllService.post.args).to.deep.equal([[job.innerJobs, { isRegular: true }, ctx]]);
    chai.expect(ResyncAllService.resyncAll.args.map(([{ id }]) => id)).to.deep.equal(['new']);
    chai.expect(ResyncSchoolsService.undoSchoolRegularResync.callCount).to.equal(0);

    // no job, or it can not be saved: its time is set back
    const { undoSchoolRegularResync } = ResyncSchoolsService;
    ResyncSchoolsService.getAllSchoolsToResync.resolves({ status: 200, value: toResync.slice(1) });
    for (const stub of [ResyncAllService.post, ResyncJobsService.post]) {
      stub.resolves(fail);
      undoSchoolRegularResync.resetHistory();
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
      chai
        .expect(undoSchoolRegularResync.args.map((args) => args.slice(0, 2)))
        .to.deep.equal([['new', lastResyncTimestamp]]);
    }
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(1);

    // a failure of the database, not another process
    ResyncSchoolsService.startSchoolRegularResync.resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);

    // failures: nothing is removed when the schools can not be read
    stubDrop.resetHistory();
    SchoolsRest.getAllByIDs.resolves({ status: 200, value: [{ id: 'new' }, { id: 'deleted' }] });
    const { getAllSchoolsToResync, getNextSchoolWaitingForResync, getAllSchoolsIDs } = ResyncSchoolsService;
    const { getAllByIDs, getAll } = SchoolsRest;
    for (const stub of [getNextSchoolWaitingForResync, getAllSchoolsToResync, getAllByIDs, getAll, getAllSchoolsIDs]) {
      stub.resolves(fail);
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    }
    chai.expect(stubDrop.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the schools that wait: one after the other, only one time in this process; a school that is saved meanwhile is done
   * too, and one that fails waits for the next time
   */
  it('should do the schools that wait one after the other', async () => {
    waitingIDs = ['A', 'B'];
    const { resyncAll } = ResyncAllService;
    let endResync = null;
    resyncAll.onFirstCall().returns(new Promise((resolve) => (endResync = resolve)));
    resyncAll.onSecondCall().callsFake(async ({ id }) => {
      waitingIDs.push(id); // it still waits
      return fail;
    });
    const getDone = () => resyncAll.args.map(([{ id }]) => id);

    const work = ResyncService.resyncAllSchools();
    await waitNextTurn();
    chai.expect(getDone()).to.deep.equal(['A']);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });

    waitingIDs.push('C');
    endResync({ status: 200, value: null }); // an admin sees the failure in the job: the record does not change
    chai.expect(await work).to.deep.equal(fail);
    chai.expect(getDone()).to.deep.equal(['A', 'B', 'C']);
    const [ofA, ofB, ofC] = ResyncSchoolsService.unlockSchool.args.map(([, objInfo]) => objInfo);
    chai.expect([ofA, ofC]).to.deep.equal([{}, { lastResyncTimestamp: startedAt }]);
    chai.expect(Object.keys(ofB)).to.deep.equal(['waitingResyncTimestamp']);

    // the next time only the one that failed; its notifications can fail too
    ResyncNotificationsService.notifyAllTargetServices.resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    chai.expect(getDone().slice(3)).to.deep.equal(['B']);
    const [, objInfo] = ResyncSchoolsService.unlockSchool.lastCall.args;
    chai.expect(objInfo).to.deep.equal({ lastResyncTimestamp: startedAt, hasNotifications: true });

    // it throws: it can start again the next time
    ResyncSchoolsService.getAllSchoolsIDs.onFirstCall().rejects(new Error('Stopped'));
    ResyncSchoolsService.getAllSchoolsIDs.resetHistory();
    chai.expect((await ResyncService.resyncAllSchools()).status).to.equal(500);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });
  }).timeout(10000);

  /**
   * the timer: every minute, or 3 minutes after a failure; the notifications do not wait for the resync of the schools
   */
  it('should do the regular works with a timer', async () => {
    const { TimerInterval, TimerRetryInterval } = ResyncConstants;
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true });
    const none = { status: 200, value: [] };
    const stubNotify = sinon.stub(ResyncSchoolsService, 'getAllSchoolsWithNotifications').resolves(none);
    const stubResync = ResyncSchoolsService.getAllSchoolsToResync;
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

    // the resync of the schools takes long: the notifications are still done every minute
    let endResync = null;
    stubResync.onCall(6).returns(new Promise((resolve) => (endResync = resolve)));
    for (const count of [7, 8, 9]) {
      chai.expect(await wait(TimerInterval)).to.deep.equal([count, 7]);
    }
    endResync(none);
    await waitNextTurn();
    chai.expect(await wait(TimerInterval)).to.deep.equal([10, 8]);
  }).timeout(10000);

  describe('all the schools', function () {
    const schools = ['North', 'South', 'East'].map((name) => ({ id: name.toLowerCase(), name }));

    beforeEach(async function () {
      SchoolsRest.getAll.resolves({ status: 200, value: schools });
      ResyncSchoolsService.getAllSchoolsIDs.resolves({ status: 200, value: schools.map(({ id }) => id) });
      sinon.stub(ResyncJobsService, 'isAllSchoolsJobInProgress').resolves({ status: 200, value: false });
      sinon.stub(ResyncJobsService, 'postAllSchools').callsFake(async (schoolsOfPart, part) => {
        const schoolsJobs = schoolsOfPart.map(({ id }) => ({ schoolID: id, innerJobs: [`job of ${id}`] }));
        return { status: 201, value: { id: `job${part}`, schoolsJobs } };
      });
    });
    const getSavedSchools = () => ResyncAllService.post.args.map(([, , ctx]) => ctx.tenantID);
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
     * it answers before the work, with its job and an event; all the schools are saved, each one with its own inner
     * jobs, then they are done one after the other
     */
    it('should resync the schools one after the other', async () => {
      let endResync = null;
      ResyncAllService.resyncAll.onFirstCall().returns(new Promise((resolve) => (endResync = resolve)));

      chai.expect(await resyncAllSchools()).to.deep.equal({ status: 202, value: { jobID: 'job1' } });
      const target = { id: 'school1', name: 'school1', type: 'resync' };
      chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'startall', target, {}, _ctx]]);
      const saved = ResyncAllService.post.args.map(([innerJobs, options]) => [innerJobs, options]);
      chai.expect(saved).to.deep.equal(schools.map(({ id }) => [[`job of ${id}`], { isRegular: false }]));
      chai.expect(getDoneSchools()).to.deep.equal(['north']);

      endResync({ status: 200, value: startedAt });
      await waitSchools();
      const done = ResyncAllService.resyncAll.args.map(([school, ctx]) => [school.id, ctx.tenantID]);
      chai.expect(done).to.deep.equal(schools.map(({ id }) => [id, id]));

      // one job, with all the schools and their target services
      const schoolsOfPart = schools.map((school) => ({ ...school, targetServicesNames }));
      chai.expect(ResyncJobsService.postAllSchools.args).to.deep.equal([[schoolsOfPart, 1, 1, _ctx]]);
      chai.expect(ResyncJobsService.post.callCount).to.equal(0);
      chai.expect(ResyncJobsService.endAll.callCount).to.equal(0);
    }).timeout(10000);

    /**
     * a job has at most MaxInnerJobs schools: the next part has its own job
     */
    it('should do very many schools in several parts', async () => {
      sinon.stub(JobsRest.Constants, 'MaxInnerJobs').value(2);
      chai.expect(await resyncAllSchools()).to.deep.equal({ status: 202, value: { jobID: 'job1' } });
      const parts = ResyncJobsService.postAllSchools.args.map(([items, ...part]) => {
        return [items.map(({ id }) => id), ...part];
      });
      chai.expect(parts).to.deep.equal([
        [['north', 'south'], 1, 2, _ctx],
        [['east'], 2, 2, _ctx],
      ]);
      chai.expect(getDoneSchools()).to.deep.equal(['north', 'south', 'east']);

      // the job of the next part is not created: only the schools before it are done
      ResyncJobsService.postAllSchools.onCall(3).resolves(fail);
      await resyncAllSchools();
      chai.expect(getDoneSchools().slice(3)).to.deep.equal(['north', 'south']);
    }).timeout(10000);

    /**
     * a school that can not be saved has its job ended, and the next ones are still done
     */
    it('should go on after a school that was not saved', async () => {
      ResyncAllService.post.onSecondCall().resolves(fail);
      await resyncAllSchools();
      chai.expect(getSavedSchools()).to.deep.equal(['north', 'south', 'east']);
      chai.expect(getDoneSchools()).to.deep.equal(['north', 'east']);
      chai.expect(ResyncJobsService.endAll.args).to.deep.equal([[['job of south'], 'failed']]);

      // it throws: only logged
      ResyncAllService.post.rejects(new Error('Stopped'));
      chai.expect((await resyncAllSchools()).status).to.equal(202);
      chai.expect(getDoneSchools()).to.have.length(2);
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
