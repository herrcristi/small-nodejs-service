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

  // what the schools have to do, when no process works on them: without a lock, or with one that has expired
  const isExpired = { 'lock.expiresAt': { $lt: now.toISOString() } };
  const isTime = { lastResyncTimestamp: { $lte: '2026-12-21T10:00:00.000Z' } }; // 7 days ago
  const toNotify = { lock: null, hasNotifications: true };
  const waitsForResync = { lock: null, waitingResyncTimestamp: { $ne: null } };

  before(async function () {});

  beforeEach(async function () {
    sinon.useFakeTimers({ now, toFake: ['Date'] });
    stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'school1' } });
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
      waitingResyncTimestamp: null,
      lastResyncTimestamp,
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
    const toResync = { lock: null, waitingResyncTimestamp: null, ...isTime };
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
   * the next school that waits: a school whose process has stopped, then the one that waits the longest
   */
  it('should get the next school that waits for a resync', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'B' }] });
    const res = await ResyncSchoolsService.getNextSchoolWaitingForResync(['A'], _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'B' } });
    const { filter, sort, limit } = stubRead.firstCall.args[1];
    chai.expect(filter).to.deep.equal({ id: { $nin: ['A'] }, $or: [waitsForResync, isExpired] });
    chai.expect([sort, limit]).to.deep.equal([{ 'lock.expiresAt': -1, waitingResyncTimestamp: 1 }, 1]);

    // none, a failure
    stubRead.resolves({ status: 200, value: [] });
    const rNone = await ResyncSchoolsService.getNextSchoolWaitingForResync([], _ctx);
    chai.expect(rNone).to.deep.equal({ status: 200, value: null });
    stubRead.resolves(fail);
    chai.expect(await ResyncSchoolsService.getNextSchoolWaitingForResync([], _ctx)).to.deep.equal(fail);

    // only one school
    const stubOne = sinon.stub(DbOpsUtils, 'getOne');
    for (const [waitingResyncTimestamp, value] of [
      [now.toISOString(), true],
      [null, false],
    ]) {
      stubOne.resolves({ status: 200, value: { id: 'A', waitingResyncTimestamp } });
      const rOne = await ResyncSchoolsService.isSchoolWaitingForResync('A', _ctx);
      chai.expect(rOne).to.deep.equal({ status: 200, value });
    }
    stubOne.resolves(notFound);
    chai.expect(await ResyncSchoolsService.isSchoolWaitingForResync('A', _ctx)).to.deep.equal(notFound);
  }).timeout(10000);

  /**
   * a saved resync: since when it waits; a school without a record gets one before
   */
  it('should set that a school waits for its resync', async () => {
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: {} });
    chai.expect((await ResyncSchoolsService.setSchoolWaitsForResync('school1', _ctx)).status).to.equal(200);
    const change = ['school1', { waitingResyncTimestamp: now.toISOString() }];
    chai.expect(stubPut.args.map((args) => args.slice(1, 3))).to.deep.equal([change]);
    chai.expect(stubPost.callCount).to.equal(0);

    stubPut.onSecondCall().resolves(notFound);
    chai.expect((await ResyncSchoolsService.setSchoolWaitsForResync('school1', _ctx)).status).to.equal(200);
    chai.expect(stubPost.callCount).to.equal(1);
    chai.expect(stubPut.args.map((args) => args.slice(1, 3))).to.deep.equal([change, change, change]);

    stubPut.resolves(notFound);
    stubPost.resolves(fail);
    chai.expect(await ResyncSchoolsService.setSchoolWaitsForResync('school1', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the regular resync: only the process that moves its time saves it; the time is set back when it was not saved
   */
  it('should start the regular resync of a school once', async () => {
    await ResyncSchoolsService.startSchoolRegularResync('school1', _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ lastResyncTimestamp: now.toISOString() });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: isTime });

    const before = '2026-12-20T10:00:00.000Z';
    await ResyncSchoolsService.undoSchoolRegularResync('school1', before, _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ lastResyncTimestamp: before });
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
   * a school is locked only when no other work has it and it has something saved; for everything that is saved also
   * when the lock of the other one expired (5 minutes without a step)
   */
  it('should lock a school for one work', async () => {
    const res = await ResyncSchoolsService.lockSchoolForResync('school1', _ctx);
    const { lockID } = res.value;
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'school1', lockID } });
    const [, , change, , , options] = stubPut.firstCall.args;
    const lock = { id: lockID, expiresAt: '2026-12-28T10:05:00.000Z' };

    // what is saved from now on sets them again
    chai.expect(change).to.deep.equal({ hasNotifications: false, waitingResyncTimestamp: null, lock });
    chai.expect(options).to.deep.equal({ filter: { $or: [waitsForResync, toNotify, isExpired] } });

    // only for its notifications: a resync that waits does not change
    await ResyncSchoolsService.lockSchoolForNotifications('school1', _ctx);
    chai.expect(Object.keys(stubPut.lastCall.args[2])).to.deep.equal(['hasNotifications', 'lock']);
    chai.expect(stubPut.lastCall.args[2]).to.include({ hasNotifications: false });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: toNotify });

    // each step: 5 minutes more, only while it is locked by this work
    await ResyncSchoolsService.extendSchoolLock(res.value, _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ 'lock.expiresAt': '2026-12-28T10:05:00.000Z' });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { 'lock.id': lockID } });

    stubPut.resolves(conflict);
    chai.expect(await ResyncSchoolsService.lockSchoolForResync('school1', _ctx)).to.deep.equal(conflict);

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
      { lastResyncTimestamp: now.toISOString() }, // a resync that is done
      { waitingResyncTimestamp: now.toISOString() }, // a regular resync that failed: it still waits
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
