const sinon = require('sinon');
const chai = require('chai');

const EventsRest = require('../../../services/rest/events.rest.js');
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
  const lockedSchool = { id: 'school1', lockID: 'L1', failedTargets: null };
  const result = { lastResyncTimestamp: '2026-12-28T10:00:00.000Z', failedTargets: null };
  const targetsNames = ['users', 'students'];
  const job = { id: 'job1', innerJobs: [{ id: 'J1' }, { id: 'J2' }] };

  // the works in the background that can go on do it
  const waitNextTurn = () => new Promise((resolve) => setImmediate(resolve));

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(SchoolsRest, 'getOne').resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [] });
    sinon.stub(EventsRest, 'raiseEventForObject').resolves({ status: 201 });
    for (const fn of ['lock', 'lockToNotify', 'lockToResync']) {
      sinon.stub(ResyncSchoolsService, fn).resolves({ status: 200, value: lockedSchool });
    }
    sinon.stub(ResyncSchoolsService, 'unlock').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'postResync').resolves({ status: 201, value: {} });
    sinon.stub(ResyncSchoolsService, 'getAllIDs').resolves({ status: 200, value: ['school1'] });
    sinon.stub(ResyncJobsService, 'post').resolves({ status: 201, value: job });
    sinon.stub(ResyncTargetsService, 'getTargetsNames').returns(targetsNames);
    sinon.stub(ResyncAllService, 'resyncAll').resolves(result);
    sinon.stub(ResyncNotificationsService, 'notifyAll').resolves({ status: 200, value: 1 });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {
    // the timers as at the start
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
    chai.expect(ResyncSchoolsService.unlock.callCount).to.equal(0);
    const school = { id: 'school1', name: 'North' };
    chai.expect(ResyncJobsService.post.args).to.deep.equal([[school, targetsNames, _ctx]]);
    const target = { id: 'school1', name: 'North', type: 'resync' };
    chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'start', target, {}, _ctx]]);

    // the work is of the school, nobody is logged in
    chai.expect(ResyncTargetsService.getTargetsNames.firstCall.args[0]).to.include({ tenantID: 'school1' });
    const [workSchool, workJob, workCtx] = ResyncAllService.resyncAll.firstCall.args;
    chai.expect([workSchool, workJob]).to.deep.equal([lockedSchool, job]);
    chai.expect(workCtx).to.include({ tenantID: 'school1', userID: 'resync', username: 'resync' });
    chai.expect(ResyncSchoolsService.lockToNotify.callCount).to.equal(0);
    endResync(result);
    await waitNextTurn();

    // unlocked with its next time, then notified for what was saved meanwhile
    chai.expect(ResyncSchoolsService.unlock.firstCall.args).to.deep.equal([lockedSchool, result, workCtx]);
    chai.expect(ResyncSchoolsService.lockToNotify.calledAfter(ResyncSchoolsService.unlock)).to.equal(true);
    chai.expect(ResyncNotificationsService.notifyAll.args).to.deep.equal([[lockedSchool, workCtx]]);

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
    ResyncSchoolsService.lock.onFirstCall().resolves(notFound);
    chai.expect((await ResyncService.resyncOneSchool('school1', _ctx)).status).to.equal(202);
    chai.expect(ResyncSchoolsService.postResync.callCount).to.equal(1);
    chai.expect(ResyncSchoolsService.lock.args.map(([id]) => id)).to.deep.equal(['school1', 'school1']);

    ResyncJobsService.post.resetHistory();
    ResyncSchoolsService.lock.resolves(conflict);
    const res = await ResyncService.resyncOneSchool('school1', _ctx);
    const msg = 'The resync of this school is already in progress';
    chai.expect([res.status, res.error.message]).to.deep.equal([409, msg]);
    ResyncSchoolsService.lock.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    ResyncSchoolsService.lock.resolves(notFound);
    ResyncSchoolsService.postResync.resolves(fail);
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);

    // an unknown school is not locked
    ResyncSchoolsService.lock.resetHistory();
    SchoolsRest.getOne.resolves(notFound);
    chai.expect(await ResyncService.resyncOneSchool('unknown', _ctx)).to.deep.equal(notFound);
    chai.expect(ResyncSchoolsService.lock.callCount).to.equal(0);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    // the jobs service does not answer: nothing is done, the school is unlocked
    SchoolsRest.getOne.resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    ResyncSchoolsService.lock.reset();
    ResyncSchoolsService.lock.resolves({ status: 200, value: lockedSchool });
    ResyncJobsService.post.resolves(fail);
    ResyncSchoolsService.unlock.resetHistory();
    ResyncAllService.resyncAll.resetHistory();
    EventsRest.raiseEventForObject.resetHistory();
    chai.expect(await ResyncService.resyncOneSchool('school1', _ctx)).to.deep.equal(fail);
    chai.expect(ResyncSchoolsService.unlock.args).to.deep.equal([[lockedSchool, {}, _ctx]]);
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the saved notifications of the schools, every minute; a school that another process locked is left to it, and one
   * that fails has notifications for the next minute
   */
  it('should notify all the schools with saved notifications', async () => {
    const schools = ['A', 'B', 'C', 'D'].map((id) => ({ id }));
    sinon.stub(ResyncSchoolsService, 'getAllToNotify').resolves({ status: 200, value: schools });
    ResyncSchoolsService.lockToNotify.onSecondCall().resolves(conflict);
    const { notifyAll } = ResyncNotificationsService;
    notifyAll.onSecondCall().resolves(fail);
    notifyAll.onThirdCall().rejects(new Error('Stopped'));

    chai.expect(await ResyncService.notifyAllSchools()).to.deep.equal({ status: 200, value: 4 });
    chai.expect(ResyncSchoolsService.lockToNotify.args.map(([id]) => id)).to.deep.equal(['A', 'B', 'C', 'D']);
    chai.expect(notifyAll.args.map(([, ctx]) => ctx.tenantID)).to.deep.equal(['A', 'C', 'D']);

    // the last one was stopped in the middle: its lock expires
    const results = ResyncSchoolsService.unlock.args.map(([, item]) => item);
    chai.expect(results).to.deep.equal([{}, { hasNotifications: true }]);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    ResyncSchoolsService.getAllToNotify.resolves(fail);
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
    ResyncSchoolsService.getAllIDs.resolves({ status: 200, value: ['A', 'new', 'deleted'] });
    SchoolsRest.getAllByIDs.resolves({ status: 200, value: [{ id: 'new', name: 'New' }] });
    const stubDrop = sinon.stub(ResyncDatabase, 'drop').resolves({ status: 200, value: true });
    const stubDelete = sinon.stub(ResyncSchoolsService, 'delete').resolves({ status: 200, value: true });
    const toResync = [{ id: 'A' }, { id: 'new' }, { id: 'deleted' }];
    sinon.stub(ResyncSchoolsService, 'getAllToResync').resolves({ status: 200, value: toResync });
    ResyncSchoolsService.lockToResync.onFirstCall().resolves(conflict);

    // call
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 2 });

    // check
    chai.expect(ResyncSchoolsService.postResync.args.map(([id]) => id)).to.deep.equal(['B']);
    chai.expect(stubDrop.args.map(([ctx]) => ctx.tenantID)).to.deep.equal(['deleted']);
    chai.expect(stubDelete.args.map(([id]) => id)).to.deep.equal(['deleted']);
    chai.expect(ResyncSchoolsService.lockToResync.args.map(([id]) => id)).to.deep.equal(['A', 'new']);
    chai.expect(ResyncJobsService.post.args.map(([school]) => school.id)).to.deep.equal(['new']);
    const [, names, ctx, options] = ResyncJobsService.post.firstCall.args;
    chai.expect([names, options]).to.deep.equal([targetsNames, { isRetry: false }]);
    chai.expect(ctx).to.include({ tenantID: 'new', userID: 'resync' });
    chai.expect(ResyncSchoolsService.unlock.firstCall.args[1]).to.deep.equal(result);

    // no job: the school is unlocked, its time did not change
    ResyncAllService.resyncAll.resetHistory();
    ResyncJobsService.post.resolves(fail);
    await ResyncService.resyncAllSchools();
    chai.expect(ResyncAllService.resyncAll.callCount).to.equal(0);
    chai.expect(ResyncSchoolsService.unlock.lastCall.args[1]).to.deep.equal({});

    // failures: nothing is removed when the schools can not be read
    stubDrop.resetHistory();
    ResyncSchoolsService.getAllToResync.resolves(fail);
    SchoolsRest.getAllByIDs.resolves({ status: 200, value: [{ id: 'new' }, { id: 'deleted' }] });
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    for (const stub of [SchoolsRest.getAllByIDs, SchoolsRest.getAll, ResyncSchoolsService.getAllIDs]) {
      stub.resolves(fail);
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal(fail);
    }
    chai.expect(stubDrop.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a resync that failed: every minute, only the services that failed, and the admins do not see these jobs; a service
   * that is not in the list anymore is not called, then all of them are
   */
  it('should call again only the services that failed', async () => {
    SchoolsRest.getAll.resolves({ status: 200, value: [{ id: 'school1', name: 'North' }] });
    sinon.stub(ResyncSchoolsService, 'getAllToResync').resolves({ status: 200, value: [{ id: 'school1' }] });
    const calls = [
      [['students'], ['students'], true],
      [['students', 'renamed'], ['students'], true],
      [['renamed'], targetsNames, false],
      [null, targetsNames, false],
    ];
    for (const [failedTargets, names, isRetry] of calls) {
      ResyncSchoolsService.lockToResync.resolves({ status: 200, value: { ...lockedSchool, failedTargets } });
      await ResyncService.resyncAllSchools();
      const [, postedNames, , options] = ResyncJobsService.post.lastCall.args;
      chai.expect([postedNames, options]).to.deep.equal([names, { isRetry }]);
    }
  }).timeout(10000);

  /**
   * the timers: both every minute; a work that still runs is not started again
   */
  it('should do the regular works with timers', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let end = null;
    const stubNotify = sinon.stub(ResyncSchoolsService, 'getAllToNotify');
    stubNotify.returns(new Promise((resolve) => (end = resolve)));
    const stubResync = sinon.stub(ResyncSchoolsService, 'getAllToResync').rejects(new Error('Stopped'));
    const settle = async () => await new Promise((resolve) => setImmediate(resolve));
    await ResyncService.init();

    // the notifications still run, the resync does not wait for them
    clock.tick(ResyncConstants.TimerInterval);
    await settle();
    clock.tick(ResyncConstants.TimerInterval);
    await settle();
    chai.expect(stubNotify.callCount).to.equal(1);
    chai.expect(stubResync.callCount).to.equal(2);

    // they ended: again the next minute
    end(fail);
    await settle();
    clock.tick(ResyncConstants.TimerInterval);
    await settle();
    chai.expect(stubNotify.callCount).to.equal(2);
    chai.expect(stubResync.callCount).to.equal(3);
  }).timeout(10000);

  /**
   * a notification of another service than the schools is not for it
   */
  it('should ignore the other notifications', async () => {
    const res = await ResyncReferencesService.notification({ serviceName: 'classes', removed: [{ id: 'math' }] }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: false });
    chai.expect((await ResyncReferencesService.notification({ removed: [] }, _ctx)).status).to.equal(400);

    // its record can not be removed: the failure is returned (the regular resync does it again)
    sinon.stub(ResyncDatabase, 'drop').resolves({ status: 200, value: true });
    sinon.stub(ResyncSchoolsService, 'delete').resolves(fail);
    const notification = { serviceName: 'schools', removed: [{ id: 'school1' }] };
    chai.expect(await ResyncReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
