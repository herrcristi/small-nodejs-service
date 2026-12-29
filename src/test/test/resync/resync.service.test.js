const sinon = require('sinon');
const chai = require('chai');

const EventsRest = require('../../../services/rest/events.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncFullService = require('../../../services/resync/resync.full.service.js');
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
  const portalID = process.env.SMALL_API_PORTAL_SCHOOL_ID;
  const fail = { status: 500, error: { message: 'Failed' } };
  const conflict = { status: 409, error: { message: 'Locked' } };
  const lockedSchool = { id: 'school1', lastSavedID: 'N1', lockID: 'L1' };
  const result = { isSent: true, resyncDelay: ResyncConstants.ResyncDelay };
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
    sinon.stub(ResyncSchoolsService, 'lock').resolves({ status: 200, value: lockedSchool });
    sinon.stub(ResyncSchoolsService, 'unlock').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'post').resolves({ status: 201, value: {} });
    sinon.stub(ResyncSchoolsService, 'getAllIDs').resolves({ status: 200, value: ['school1'] });
    sinon.stub(ResyncJobsService, 'post').resolves({ status: 201, value: job });
    sinon.stub(ResyncTargetsService, 'getTargetsNames').returns(targetsNames);
    sinon.stub(ResyncFullService, 'resyncAll').resolves(result);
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
    ResyncFullService.resyncAll.returns(new Promise((resolve) => (endResync = resolve)));

    // call
    const res = await ResyncService.resyncSchool('school1', _ctx);

    // check: answered, the work still runs
    chai.expect(res).to.deep.equal({ status: 202, value: { id: 'school1', jobID: 'job1' } });
    chai.expect(ResyncSchoolsService.unlock.callCount).to.equal(0);
    const school = { id: 'school1', name: 'North' };
    chai.expect(ResyncJobsService.post.args).to.deep.equal([[school, targetsNames, _ctx]]);
    const target = { id: 'school1', name: 'North', type: 'school' };
    chai.expect(EventsRest.raiseEventForObject.args).to.deep.equal([['resync', 'start', target, {}, _ctx]]);

    // the work is of the school, nobody is logged in
    chai.expect(ResyncTargetsService.getTargetsNames.args).to.deep.equal([['school1']]);
    const [workSchool, workJob, workCtx] = ResyncFullService.resyncAll.firstCall.args;
    chai.expect([workSchool, workJob]).to.deep.equal([lockedSchool, job]);
    chai.expect(workCtx).to.include({ tenantID: 'school1', userID: 'resync', username: 'resync' });
    ResyncSchoolsService.unlock.onFirstCall().resolves({ status: 200, value: { isSavedMeanwhile: true } });
    const stubSend = sinon.stub(ResyncNotificationsService, 'sendAll').resolves({ status: 200, value: 0 });
    endResync(result);
    await waitNextTurn();

    // unlocked with its next times; what was saved meanwhile is sent now
    chai.expect(ResyncSchoolsService.unlock.firstCall.args).to.deep.equal([lockedSchool, result, workCtx]);
    chai.expect(stubSend.callCount).to.equal(1);

    // the work throws: only logged
    ResyncFullService.resyncAll.rejects(new Error('Stopped'));
    chai.expect((await ResyncService.resyncSchool('school1', _ctx)).status).to.equal(202);
  }).timeout(10000);

  /**
   * a resync that can not start: an unknown school, a school that is locked by another work, no job
   */
  it('should refuse the resync that can not start', async () => {
    // the first resync of the school: it gets its record
    const notFound = { status: 404, error: { message: 'Not found' } };
    ResyncSchoolsService.lock.onFirstCall().resolves(notFound);
    chai.expect((await ResyncService.resyncSchool('school1', _ctx)).status).to.equal(202);
    chai.expect(ResyncSchoolsService.post.callCount).to.equal(1);
    chai.expect(ResyncSchoolsService.lock.args.map(([, fieldName]) => fieldName)).to.deep.equal([null, null]);

    ResyncJobsService.post.resetHistory();
    ResyncSchoolsService.lock.resolves(conflict);
    const res = await ResyncService.resyncSchool('school1', _ctx);
    const msg = 'The resync of this school is already in progress';
    chai.expect([res.status, res.error.message]).to.deep.equal([409, msg]);
    ResyncSchoolsService.lock.resolves(fail);
    chai.expect(await ResyncService.resyncSchool('school1', _ctx)).to.deep.equal(fail);
    ResyncSchoolsService.lock.resolves(notFound);
    ResyncSchoolsService.post.resolves(fail);
    chai.expect(await ResyncService.resyncSchool('school1', _ctx)).to.deep.equal(fail);

    // an unknown school is not locked
    ResyncSchoolsService.lock.resetHistory();
    SchoolsRest.getOne.resolves(notFound);
    chai.expect(await ResyncService.resyncSchool('unknown', _ctx)).to.deep.equal(notFound);
    chai.expect(ResyncSchoolsService.lock.callCount).to.equal(0);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    // the jobs service does not answer: nothing is done, the school is unlocked
    SchoolsRest.getOne.resolves({ status: 200, value: { id: 'school1', name: 'North' } });
    ResyncSchoolsService.lock.reset();
    ResyncSchoolsService.lock.resolves({ status: 200, value: lockedSchool });
    ResyncJobsService.post.resolves(fail);
    ResyncSchoolsService.unlock.resetHistory();
    ResyncFullService.resyncAll.resetHistory();
    EventsRest.raiseEventForObject.resetHistory();
    chai.expect(await ResyncService.resyncSchool('school1', _ctx)).to.deep.equal(fail);
    chai.expect(ResyncSchoolsService.unlock.args).to.deep.equal([[lockedSchool, { isSent: false }, _ctx]]);
    chai.expect(ResyncFullService.resyncAll.callCount).to.equal(0);
    chai.expect(EventsRest.raiseEventForObject.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a change that very many objects reference (startResync): it is saved, then the saved notifications of its school are
   * sent; the answer does not wait for them
   */
  it('should send a change now', async () => {
    const stubSave = sinon.stub(ResyncNotificationsService, 'post').resolves({ status: 201, value: 1 });
    let endSend = null;
    const stubSend = sinon.stub(ResyncNotificationsService, 'sendAll');
    stubSend.returns(new Promise((resolve) => (endSend = resolve)));
    const objInfo = { serviceName: 'schools', targetServiceName: 'users', startResync: true, objs: [{ id: 'A' }] };
    chai.expect(await ResyncService.post(objInfo, _ctx)).to.deep.equal({ status: 201, value: 1 });
    await waitNextTurn();
    chai
      .expect(ResyncSchoolsService.lock.args.map(([id, fieldName]) => [id, fieldName]))
      .to.deep.equal([[portalID, null]]);
    chai.expect(stubSave.calledBefore(ResyncSchoolsService.lock)).to.equal(true);
    chai.expect(stubSend.callCount).to.equal(1);
    chai.expect(ResyncSchoolsService.unlock.callCount).to.equal(0);
    endSend({ status: 200, value: 5 });
    await waitNextTurn();
    chai.expect(ResyncSchoolsService.unlock.firstCall.args.slice(0, 2)).to.deep.equal([lockedSchool, { isSent: true }]);

    // others were saved after the last read: they are sent too, before a failure or the last ones
    stubSend.reset();
    stubSend.resolves({ status: 200, value: 1 });
    ResyncSchoolsService.unlock.onSecondCall().resolves({ status: 200, value: { isSavedMeanwhile: true } });
    chai.expect((await ResyncService.post(objInfo, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(stubSend.callCount).to.equal(2);

    // the service still fails: they wait for the timer
    stubSend.reset();
    stubSend.resolves(fail);
    ResyncSchoolsService.unlock.onCall(3).resolves({ status: 200, value: { isSavedMeanwhile: true } });
    chai.expect((await ResyncService.post(objInfo, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(stubSend.callCount).to.equal(1);

    // the school is locked: the work in progress sends it too; an exception is only logged
    ResyncSchoolsService.lock.reset();
    ResyncSchoolsService.lock.resolves({ status: 200, value: lockedSchool });
    ResyncSchoolsService.lock.onFirstCall().resolves(conflict);
    chai.expect((await ResyncService.post(objInfo, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(stubSend.callCount).to.equal(1);
    stubSend.rejects(new Error('Stopped'));
    chai.expect((await ResyncService.post(objInfo, _ctx)).status).to.equal(201);
    await waitNextTurn();
    chai.expect(stubSend.callCount).to.equal(2);

    // not saved, or not asked for: nothing is sent now
    ResyncSchoolsService.lock.resetHistory();
    chai.expect((await ResyncService.post({ ...objInfo, startResync: false }, _ctx)).status).to.equal(201);
    stubSave.resolves(fail);
    chai.expect(await ResyncService.post(objInfo, _ctx)).to.deep.equal(fail);
    chai.expect(ResyncSchoolsService.lock.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the regular sending: each school whose time has come, without a job; one that another process locked is left to it
   */
  it('should send the failed notifications of the schools whose time has come', async () => {
    const schools = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
    sinon.stub(ResyncSchoolsService, 'getAllToSend').resolves({ status: 200, value: schools });
    ResyncSchoolsService.lock.onSecondCall().resolves(conflict);
    const stubSend = sinon.stub(ResyncNotificationsService, 'sendAll').resolves({ status: 200, value: 1 });
    stubSend.onSecondCall().resolves(fail);

    chai.expect(await ResyncService.sendAllNotifications()).to.deep.equal({ status: 200, value: 3 });
    const locks = ResyncSchoolsService.lock.args.map(([id, fieldName]) => [id, fieldName]);
    chai.expect(locks).to.deep.equal(schools.map(({ id }) => [id, 'sendAt']));
    chai.expect(stubSend.args.map(([, ctx]) => ctx.tenantID)).to.deep.equal(['A', 'C']);
    const results = ResyncSchoolsService.unlock.args.map(([, item]) => item);
    chai.expect(results).to.deep.equal([{ isSent: true }, { isSent: false }]);
    chai.expect(ResyncJobsService.post.callCount).to.equal(0);

    ResyncSchoolsService.getAllToSend.resolves(fail);
    chai.expect(await ResyncService.sendAllNotifications()).to.deep.equal(fail);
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
    ResyncSchoolsService.lock.onFirstCall().resolves(conflict);

    // call
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 2 });

    // check
    chai.expect(ResyncSchoolsService.post.args.map(([id]) => id)).to.deep.equal(['B']);
    chai.expect(stubDrop.args.map(([ctx]) => ctx.tenantID)).to.deep.equal(['deleted']);
    chai.expect(stubDelete.args.map(([id]) => id)).to.deep.equal(['deleted']);
    chai.expect(ResyncSchoolsService.lock.args.map(([id]) => id)).to.deep.equal(['A', 'new']);
    chai.expect(ResyncJobsService.post.args.map(([school]) => school.id)).to.deep.equal(['new']);
    chai.expect(ResyncJobsService.post.firstCall.args[2]).to.include({ tenantID: 'new', userID: 'resync' });
    chai.expect(ResyncSchoolsService.unlock.callCount).to.equal(1);

    // no job: the school is unlocked, its time did not change
    ResyncFullService.resyncAll.resetHistory();
    ResyncJobsService.post.resolves(fail);
    await ResyncService.resyncAllSchools();
    chai.expect(ResyncFullService.resyncAll.callCount).to.equal(0);
    chai.expect(ResyncSchoolsService.unlock.lastCall.args[1]).to.deep.equal({ isSent: false });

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
   * the timers: the failed notifications every minute, the resync every hour; a work that still runs is not started
   * again
   */
  it('should do the regular works with timers', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let end = null;
    const stubSend = sinon.stub(ResyncSchoolsService, 'getAllToSend');
    stubSend.returns(new Promise((resolve) => (end = resolve)));
    const stubResync = sinon.stub(ResyncSchoolsService, 'getAllToResync').rejects(new Error('Stopped'));
    const settle = async () => await new Promise((resolve) => setImmediate(resolve));
    await ResyncService.init();

    clock.tick(ResyncConstants.SendInterval);
    clock.tick(ResyncConstants.SendInterval);
    chai.expect(stubSend.callCount).to.equal(1);
    end(fail);
    await settle();
    clock.tick(ResyncConstants.SendInterval);
    chai.expect(stubSend.callCount).to.equal(2);

    chai.expect(stubResync.callCount).to.equal(0);
    clock.tick(ResyncConstants.ResyncInterval);
    await settle();
    clock.tick(ResyncConstants.ResyncInterval);
    await settle();
    chai.expect(stubResync.callCount).to.equal(2);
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
