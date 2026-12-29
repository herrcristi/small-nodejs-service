const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');

/**
 * when each school is resynced, and by which process of the resync service
 */
describe('Resync Schools Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en' };
  const now = new Date('2026-12-28T10:00:00.000Z');
  const conflict = { status: 409, error: { message: 'Conflict' } };
  const notFound = { status: 404, error: { message: 'Not found' } };
  const fail = { status: 500, error: { message: 'Database failure' } };
  let stubPut = null;

  // the schools that no process works on: without a lock, or with one that has expired
  const isExpired = { 'lock.expiresAt': { $lt: now.toISOString() } };
  const isFree = { $or: [{ lock: null }, isExpired] };
  const toResync = { ...isFree, lastResyncTimestamp: { $lte: '2026-12-21T10:00:00.000Z' } }; // 7 days ago
  const toNotify = { $or: [{ lock: null, hasNotifications: true }, isExpired] };

  before(async function () {});

  beforeEach(async function () {
    sinon.useFakeTimers({ now, toFake: ['Date'] });
    stubPut = sinon
      .stub(DbOpsUtils, 'put')
      .resolves({ status: 200, value: { id: 'school1', failedTargetServicesNames: null } });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a school that gets its record: its first resync is in the next 7 days, at a random time; it can have notifications
   * that were saved before
   */
  it('should post a school once', async () => {
    sinon.stub(Math, 'random').returns(0.5);
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: { id: 'school1' } });
    chai.expect((await ResyncSchoolsService.postSchoolResync('school1', _ctx)).status).to.equal(201);
    const lastResyncTimestamp = '2026-12-24T22:00:00.000Z'; // 3.5 days ago: the next one is in 3.5 days
    const record = {
      id: 'school1',
      hasNotifications: true,
      lastResyncTimestamp,
      failedTargetServicesNames: null,
      lock: null,
    };
    chai.expect(stubPost.firstCall.args[1]).to.deep.equal(record);

    // another process posted it
    stubPost.resolves(conflict);
    chai
      .expect(await ResyncSchoolsService.postSchoolResync('school1', _ctx))
      .to.deep.equal({ status: 200, value: false });
    stubPost.resolves(fail);
    chai.expect(await ResyncSchoolsService.postSchoolResync('school1', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the schools with notifications, the ones whose time has come, and all of them; a deleted school that has no record
   * is not an error
   */
  it('should get the schools and delete one', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'A' }, { id: 'B' }] });
    await ResyncSchoolsService.getAllSchoolsWithNotifications(_ctx);
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal(toNotify);
    await ResyncSchoolsService.getAllSchoolsToResync(_ctx);
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal(toResync);
    chai.expect(await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).to.deep.equal({ status: 200, value: ['A', 'B'] });
    stubRead.resolves(fail);
    chai.expect(await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).to.deep.equal(fail);

    const stubDelete = sinon.stub(DbOpsUtils, 'delete').resolves(notFound);
    chai.expect(await ResyncSchoolsService.deleteSchoolResync('A', _ctx)).to.deep.equal({ status: 200, value: false });
    stubDelete.resolves(fail);
    chai.expect(await ResyncSchoolsService.deleteSchoolResync('A', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * saved notifications: a school without a record gets one
   */
  it('should set that a school has notifications', async () => {
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: {} });
    chai.expect((await ResyncSchoolsService.setSchoolHasNotifications('school1', _ctx)).status).to.equal(200);
    chai.expect(stubPut.firstCall.args.slice(1, 3)).to.deep.equal(['school1', { hasNotifications: true }]);
    chai.expect(stubPost.callCount).to.equal(0);

    stubPut.resolves(notFound);
    chai.expect((await ResyncSchoolsService.setSchoolHasNotifications('school1', _ctx)).status).to.equal(201);
    chai.expect(stubPost.firstCall.args[1]).to.include({ id: 'school1', hasNotifications: true });

    stubPut.resolves(fail);
    chai.expect(await ResyncSchoolsService.setSchoolHasNotifications('school1', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a school is locked only when no other work has it, or the lock of the other one expired (5 minutes without a step);
   * for a regular work only when it has notifications, or when its time has come
   */
  it('should lock a school for one work', async () => {
    const res = await ResyncSchoolsService.lockSchool('school1', _ctx);
    const { lockID } = res.value;
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'school1', lockID, failedTargetServicesNames: null } });
    const [, , change, , , options] = stubPut.firstCall.args;
    const lock = { id: lockID, expiresAt: '2026-12-28T10:05:00.000Z' };
    chai.expect(change).to.deep.equal({ lock });
    chai.expect(options).to.deep.equal({ filter: isFree });

    // for its notifications: the ones that are saved from now on set it again
    await ResyncSchoolsService.lockSchoolForNotifications('school1', _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.include({ hasNotifications: false });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: toNotify });

    // for its regular resync, with the services that failed the last time
    stubPut.resolves({ status: 200, value: { id: 'school1', failedTargetServicesNames: ['groups'] } });
    const rResync = await ResyncSchoolsService.lockSchoolForResync('school1', _ctx);
    chai.expect(rResync.value.failedTargetServicesNames).to.deep.equal(['groups']);
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: toResync });

    // each step: 5 minutes more, only while it is locked by this work
    await ResyncSchoolsService.extendSchoolLock(res.value, _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ 'lock.expiresAt': '2026-12-28T10:05:00.000Z' });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { 'lock.id': lockID } });

    stubPut.resolves(conflict);
    chai.expect(await ResyncSchoolsService.lockSchool('school1', _ctx)).to.deep.equal(conflict);

    // another process has the school, or it was deleted; a failure of the database does not stop the resync
    chai.expect(await ResyncSchoolsService.extendSchoolLock(res.value, _ctx)).to.deep.equal(conflict);
    stubPut.resolves(notFound);
    chai.expect(await ResyncSchoolsService.extendSchoolLock(res.value, _ctx)).to.deep.equal(notFound);
    stubPut.resolves(fail);
    chai
      .expect(await ResyncSchoolsService.extendSchoolLock(res.value, _ctx))
      .to.deep.equal({ status: 200, value: true });
  }).timeout(10000);

  /**
   * the end of the work: only what is given changes, and only while the school is locked by this work
   */
  it('should unlock a school with the result', async () => {
    const lockedSchool = { id: 'school1', lockID: 'L1' };

    const results = [
      {}, // everything was sent
      { hasNotifications: true }, // some could not be sent
      { lastResyncTimestamp: now.toISOString(), failedTargetServicesNames: null }, // a resync that is done
      { failedTargetServicesNames: ['groups'] }, // a regular resync that failed: its time does not change
    ];
    for (const result of results) {
      chai.expect((await ResyncSchoolsService.unlockSchool(lockedSchool, result, _ctx)).status).to.equal(200);
      chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ ...result, lock: null });
      chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { 'lock.id': 'L1' } });
    }

    // another process has the school, a failure of the database
    for (const failure of [conflict, fail]) {
      stubPut.resolves(failure);
      chai.expect(await ResyncSchoolsService.unlockSchool(lockedSchool, {}, _ctx)).to.deep.equal(failure);
    }
  }).timeout(10000);
});
