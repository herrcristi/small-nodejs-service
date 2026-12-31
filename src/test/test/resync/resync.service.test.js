const sinon = require('sinon');
const chai = require('chai');

const EventsRest = require('../../../services/rest/events.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncQueueService = require('../../../services/resync/resync.queue.service.js');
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
  const done = { status: 200, value: true };
  const targetServicesNames = ['users', 'students'];
  const job = { id: 'job1', innerJobs: [{ id: 'J1' }, { id: 'J2' }] };

  // the saved resyncs, as the database has them: { school1: ['users', 'students'] }, a target service is there until it
  // is done; and the schools that wait
  let saved = {};
  let waitingIDs = [];
  const setSaved = (schoolID) => {
    saved[schoolID] = [...targetServicesNames];
    waitingIDs.push(schoolID);
  };

  // the works of a kind (notify or resync) that were put in the queues: ['users school1', ...]
  const getWorks = (work) => {
    const works = ResyncQueueService.put.args.filter(([name]) => name === work);
    return works.map(([, targetServiceName, ctx]) => `${targetServiceName} ${ctx.tenantID}`);
  };

  // the result of a resync: { 'users school1': the result, or a function that gives it }
  let results = {};

  // the works in the background that can go on do it
  const waitNextTurn = () => new Promise((resolve) => setImmediate(resolve));

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(SchoolsRest, 'getOne').resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [] });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves({ status: 201 });
    saved = {};
    waitingIDs = [];
    results = {};
    sinon.stub(ResyncQueueService, 'put').callsFake(async (work, targetServiceName, { tenantID }) => {
      if (work === ResyncConstants.Work.Notify) {
        return done;
      }

      const result = results[`${targetServiceName} ${tenantID}`] || done;
      const r = typeof result === 'function' ? await result() : result;
      if (!r.error) {
        saved[tenantID] = saved[tenantID].filter((name) => name !== targetServiceName);
      }
      return r;
    });
    sinon.stub(ResyncAllService, 'getNextTargetServiceName').callsFake(async (failedNames, { tenantID }) => {
      const name = saved[tenantID]?.find((item) => !failedNames.includes(item));
      return { status: 200, value: name || null };
    });
    sinon.stub(ResyncSchoolsService, 'getSchoolWaitingResyncTimestamp').resolves({ status: 200, value: 'since' });
    sinon.stub(ResyncSchoolsService, 'endSchoolResync').callsFake(async (id, since, objInfo) => {
      if (!objInfo.waitingResyncTimestamp) {
        waitingIDs = waitingIDs.filter((waitingID) => waitingID !== id);
      }
      return { status: 200, value: {} };
    });
    sinon.stub(ResyncSchoolsService, 'getNextSchoolWaitingForResync').callsFake(async (triedSchoolsIDs) => {
      const id = waitingIDs.find((waitingID) => !triedSchoolsIDs.includes(waitingID));
      return { status: 200, value: id ? { id } : null };
    });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsToResync').resolves({ status: 200, value: [] });
    sinon.stub(ResyncSchoolsService, 'startSchoolRegularResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'undoSchoolRegularResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'postSchoolResync').resolves({ status: 201, value: {} });
    sinon.stub(ResyncSchoolsService, 'getAllSchoolsIDs').resolves({ status: 200, value: ['school1'] });
    sinon.stub(ResyncJobsService, 'post').resolves({ status: 201, value: job });
    sinon.stub(ResyncJobsService, 'endAll').resolves();
    sinon.stub(ResyncTargetsService, 'getTargetServicesNames').returns(targetServicesNames);
    sinon.stub(ResyncAllService, 'isInProgress').resolves({ status: 200, value: false });
    sinon.stub(ResyncAllService, 'post').callsFake(async (innerJobs, options, ctx) => {
      setSaved(ctx.tenantID);
      return { status: 201, value: innerJobs.length };
    });
    sinon.stub(ResyncAllService, 'endAllJobs').resolves({ status: 200, value: 0 });
    sinon.stub(ResyncLocksService, 'getAllWithNotifications').resolves({ status: 200, value: [] });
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
    const stubSave = sinon
      .stub(ResyncNotificationsService, 'post')
      .callsFake(async (targetServiceName, notifications) => {
        return { status: 201, value: notifications.length };
      });
    const getSaved = async (objInfo) => {
      stubSave.resetHistory();
      const res = await ResyncService.post(objInfo, _ctx);
      chai.expect(res.status).to.equal(201);
      return stubSave.args.map(([targetServiceName, notifications, ctx]) => {
        chai.expect(targetServiceName).to.equal(objInfo.targetServiceName);
        return [ctx.tenantID, notifications.map((item) => item.referenceID)];
      });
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
    const notification = { referenceServiceName: 'students', referenceID: 'new', previousID: 'old' };
    chai.expect(stubSave.firstCall.args.slice(0, 2)).to.deep.equal(['groups', [notification]]);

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
  }).timeout(10000);

  /**
   * a received change is put in the queue of its target service as soon as it is saved, in each school, and the service
   * that has it is answered before; what could not be saved is not put
   */
  it('should send a change right after it is saved', async () => {
    const stubSave = sinon.stub(ResyncNotificationsService, 'post').resolves({ status: 201, value: 1 });
    ResyncQueueService.put.returns(new Promise(() => {})); // it never ends: the answer does not wait for it
    const objs = [{ id: 'jane', schoolsIDs: ['A', 'B', 'C'] }];
    const change = { serviceName: 'users', targetServiceName: 'students', objs };
    stubSave.onSecondCall().resolves(fail);
    chai.expect(await ResyncService.post(change, _ctx)).to.deep.equal(fail);
    chai.expect(getWorks('notify')).to.deep.equal(['students A', 'students C']);
    chai.expect(getWorks('resync')).to.deep.equal([]);
    chai.expect(stubSave.calledBefore(ResyncQueueService.put)).to.equal(true);

    // the work is of the school, nobody is logged in
    const [, , ctx] = ResyncQueueService.put.firstCall.args;
    chai.expect(ctx).to.include({ tenantID: 'A', userID: 'resync', username: 'resync' });
  }).timeout(10000);

  /**
   * a resync asked by an admin: it is saved, and it answers before the work, with its job and an event that names who
   * asked
   */
  it('should start the resync of a school', async () => {
    let endUsers = null;
    results['users school1'] = () => new Promise((resolve) => (endUsers = resolve));

    // call
    const res = await ResyncService.resyncOneSchool('school1', _ctx);
    await waitNextTurn();

    // check: answered, the work still runs
    chai.expect(res).to.deep.equal({ status: 202, value: { id: 'school1', jobID: 'job1' } });
    const school = { id: 'school1', name: 'North' };
    chai.expect(ResyncJobsService.post.args).to.deep.equal([[school, targetServicesNames, _ctx]]);
    const target = { id: 'school1', name: 'North', type: 'resync' };
    chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'start', target, {}, _ctx]]);

    // it was saved before the work, in the school; the work is of the school, nobody is logged in
    const [innerJobs, options, workCtx] = ResyncAllService.post.firstCall.args;
    chai.expect([innerJobs, options]).to.deep.equal([job.innerJobs, { isRegular: false }]);
    chai.expect(workCtx).to.include({ tenantID: 'school1', userID: 'resync', username: 'resync' });
    chai.expect(ResyncAllService.post.calledBefore(ResyncQueueService.put)).to.equal(true);
    chai.expect(ResyncQueueService.put.args).to.deep.equal([['resync', 'users', workCtx]]);
    chai.expect(ResyncSchoolsService.endSchoolResync.callCount).to.equal(0);

    // the next target service; the notifications of the first one that were saved meanwhile are sent
    const before = Date.now();
    endUsers(done);
    await waitNextTurn();
    chai.expect(getWorks('resync')).to.deep.equal(['users school1', 'students school1']);
    chai.expect(getWorks('notify')).to.deep.equal(['users school1', 'students school1']);

    // all of them are done: the next regular one is 7 days after the start of this one
    const [id, since, objInfo] = ResyncSchoolsService.endSchoolResync.firstCall.args;
    chai.expect([id, since, objInfo.waitingResyncTimestamp]).to.deep.equal(['school1', 'since', null]);
    chai.expect(before - new Date(objInfo.lastResyncTimestamp)).to.be.within(0, 5000);
    chai.expect(ResyncSchoolsService.endSchoolResync.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a target service that fails: the next one is still done, its notifications too, and the school still waits for the
   * one that failed; for a resync of an admin (the failure is in the job) the school does not wait, and the time of its
   * last resync stays
   */
  it('should do the next target service after a failure', async () => {
    setSaved('school1');
    results['users school1'] = fail;
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    chai.expect(getWorks('resync')).to.deep.equal(['users school1', 'students school1']);
    chai.expect(getWorks('notify')).to.deep.equal(['users school1', 'students school1']);
    const { endSchoolResync } = ResyncSchoolsService;
    const [, , failed] = endSchoolResync.lastCall.args;
    chai.expect(Object.keys(failed)).to.deep.equal(['waitingResyncTimestamp']);
    chai.expect(failed.waitingResyncTimestamp).to.not.equal(null);

    // the next time only this one
    ResyncQueueService.put.resetHistory();
    results = {};
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 1 });
    chai.expect(getWorks('resync')).to.deep.equal(['users school1']);
    chai.expect(endSchoolResync.lastCall.args[2]).to.deep.equal({ waitingResyncTimestamp: null });

    // the one of an admin
    setSaved('school1');
    results['users school1'] = { status: 200, value: false };
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 1 });
    chai.expect(endSchoolResync.lastCall.args[2]).to.deep.equal({ waitingResyncTimestamp: null });
  }).timeout(10000);

  /**
   * another process does the school, or it was deleted: this one leaves it as it is, and it still waits; the same after
   * a failure of the database
   */
  it('should leave a school that another process does', async () => {
    setSaved('school1');
    for (const status of [409, 404]) {
      ResyncQueueService.put.resetHistory();
      results['users school1'] = { status, error: { message: 'Not locked' } };
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });
      chai.expect(getWorks('resync')).to.deep.equal(['users school1']);
      chai.expect(getWorks('notify')).to.deep.equal([]);
    }

    ResyncQueueService.put.resetHistory();
    const { getSchoolWaitingResyncTimestamp } = ResyncSchoolsService;
    ResyncAllService.getNextTargetServiceName.onCall(2).resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    getSchoolWaitingResyncTimestamp.resolves(fail);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    getSchoolWaitingResyncTimestamp.rejects(new Error('Stopped'));
    chai.expect((await ResyncService.resyncAllSchools()).status).to.equal(500);
    chai.expect(ResyncQueueService.put.callCount).to.equal(0);
    chai.expect(ResyncSchoolsService.endSchoolResync.callCount).to.equal(0);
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
    chai.expect(ResyncQueueService.put.callCount).to.equal(0);
    chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the timer: every target service that still has saved notifications is put in its queue at the same time, so none
   * waits for another one; the first failure is returned at the end
   */
  it('should notify all the target services with saved notifications', async () => {
    const { getAllWithNotifications } = ResyncLocksService;
    const names = ['students A', 'schedules A', 'students B'];
    const value = names.map((name) => {
      const [targetServiceName, schoolID] = name.split(' ');
      return { schoolID, targetServiceName };
    });
    getAllWithNotifications.resolves({ status: 200, value });
    let endStudents = null;
    ResyncQueueService.put.onFirstCall().returns(new Promise((resolve) => (endStudents = resolve)));

    const work = ResyncService.notifyAllTargetServices();
    await waitNextTurn();
    chai.expect(getWorks('notify')).to.deep.equal(names);
    endStudents(done);
    chai.expect(await work).to.deep.equal({ status: 200, value: 3 });

    ResyncQueueService.put.resetHistory();
    ResyncQueueService.put.onSecondCall().resolves(fail);
    chai.expect(await ResyncService.notifyAllTargetServices()).to.deep.equal(fail);
    chai.expect(getWorks('notify')).to.deep.equal(names);

    getAllWithNotifications.resolves(fail);
    chai.expect(await ResyncService.notifyAllTargetServices()).to.deep.equal(fail);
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
    chai.expect(getWorks('resync')).to.deep.equal(['users new', 'students new']);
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
    chai.expect(getWorks('resync')).to.have.length(2);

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
    ['A', 'B'].forEach(setSaved);
    let endUsers = null;
    results['users A'] = () => new Promise((resolve) => (endUsers = resolve));
    results['users B'] = fail;

    const work = ResyncService.resyncAllSchools();
    await waitNextTurn();
    chai.expect(getWorks('resync')).to.deep.equal(['users A']);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });

    setSaved('C');
    endUsers(done);
    chai.expect(await work).to.deep.equal(fail);
    const works = ['A', 'B', 'C'].flatMap((id) => [`users ${id}`, `students ${id}`]);
    chai.expect(getWorks('resync')).to.deep.equal(works);

    // the next time only the one that failed
    results = {};
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 1 });
    chai.expect(getWorks('resync').slice(6)).to.deep.equal(['users B']);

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
    const { Interval, RetryInterval } = ResyncConstants.Timer;
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldClearNativeTimers: true });
    const none = { status: 200, value: [] };
    const stubNotify = ResyncLocksService.getAllWithNotifications;
    const stubResync = ResyncSchoolsService.getAllSchoolsToResync;
    const wait = async (time) => {
      clock.tick(time);
      await waitNextTurn();
      return [stubNotify.callCount, stubResync.callCount];
    };

    // once, also when it is started again
    await ResyncService.init();
    await ResyncService.init();
    chai.expect(await wait(Interval - 1)).to.deep.equal([0, 0]);
    chai.expect(await wait(1)).to.deep.equal([1, 1]);

    // the notifications still run: nothing is started again
    let end = null;
    stubNotify.returns(new Promise((resolve) => (end = resolve)));
    chai.expect(await wait(Interval)).to.deep.equal([2, 1]);
    chai.expect(await wait(RetryInterval)).to.deep.equal([2, 1]);

    // they failed: the resync is still done, and the next time is in 3 minutes
    end(fail);
    chai.expect(await wait(0)).to.deep.equal([2, 2]);
    stubNotify.resolves(none);
    chai.expect(await wait(RetryInterval - 1)).to.deep.equal([2, 2]);
    chai.expect(await wait(1)).to.deep.equal([3, 3]);

    // the resync fails, or throws
    stubResync.onCall(3).resolves(fail);
    stubResync.onCall(4).rejects(new Error('Stopped'));
    chai.expect(await wait(Interval)).to.deep.equal([4, 4]);
    for (const count of [5, 6]) {
      chai.expect(await wait(Interval)).to.deep.equal([count - 1, count - 1]);
      chai.expect(await wait(RetryInterval - Interval)).to.deep.equal([count, count]);
    }

    // the resync of the schools takes long: the notifications are still done every minute
    let endResync = null;
    stubResync.onCall(6).returns(new Promise((resolve) => (endResync = resolve)));
    for (const count of [7, 8, 9]) {
      chai.expect(await wait(Interval)).to.deep.equal([count, 7]);
    }
    endResync(none);
    await waitNextTurn();
    chai.expect(await wait(Interval)).to.deep.equal([10, 8]);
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
    // the schools whose first target service was called
    const getDoneSchools = () => {
      const works = getWorks('resync').filter((work) => work.startsWith('users '));
      return works.map((work) => work.replace('users ', ''));
    };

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
      let endUsers = null;
      results['users north'] = () => new Promise((resolve) => (endUsers = resolve));

      chai.expect(await resyncAllSchools()).to.deep.equal({ status: 202, value: { jobID: 'job1' } });
      const target = { id: 'school1', name: 'school1', type: 'resync' };
      chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'startall', target, {}, _ctx]]);
      const saved = ResyncAllService.post.args.map(([innerJobs, options]) => [innerJobs, options]);
      chai.expect(saved).to.deep.equal(schools.map(({ id }) => [[`job of ${id}`], { isRegular: false }]));
      chai.expect(getDoneSchools()).to.deep.equal(['north']);

      endUsers(done);
      await waitSchools();
      const works = schools.flatMap(({ id }) => [`users ${id}`, `students ${id}`]);
      chai.expect(getWorks('resync')).to.deep.equal(works);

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
      chai.expect(ResyncQueueService.put.callCount).to.equal(0);
    }).timeout(10000);
  });

  /**
   * a notification of another service than the schools is not for it
   */
  it('should ignore the other notifications', async () => {
    const res = await ResyncReferencesService.notification({ serviceName: 'classes', removed: [{ id: 'math' }] }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: false });
    chai.expect((await ResyncReferencesService.notification({ removed: [] }, _ctx)).status).to.equal(400);

    // its records can not be removed: the failure is returned (the regular resync does it again)
    sinon.stub(ResyncDatabase, 'drop').resolves({ status: 200, value: true });
    sinon.stub(ResyncSchoolsService, 'deleteSchoolResync').resolves(fail);
    const notification = { serviceName: 'schools', removed: [{ id: 'school1' }] };
    chai.expect(await ResyncReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
