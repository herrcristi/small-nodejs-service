const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');

/**
 * the target services of a school: which ones have notifications, and which process calls them
 */
describe('Resync Locks Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const now = new Date('2026-12-28T10:00:00.000Z');
  const conflict = { status: 409, error: { message: 'Conflict' } };
  const notFound = { status: 404, error: { message: 'Not found' } };
  const fail = { status: 500, error: { message: 'Database failure' } };
  let stubPut = null;

  // without a lock, or with one that has expired (its process has stopped)
  const isExpired = { 'lock.expiresAt': { $lt: now.toISOString() } };
  const hasNotifications = { $or: [{ lock: null, hasNotifications: true }, isExpired] };
  const isFree = { $or: [{ lock: null }, isExpired] };
  const expiresAt = '2026-12-28T10:05:00.000Z'; // 5 minutes

  // the changes of the records: [[id, objInfo, options], ...]
  const getChanges = () => stubPut.args.map(([, id, objInfo, , , options]) => [id, objInfo, options]);

  before(async function () {});

  beforeEach(async function () {
    sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(ResyncConstants.Lock, 'RetryInterval').value(1);
    stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: {} });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * saved notifications: a target service without a record gets one before, and its school too
   */
  it('should set that a target service has notifications', async () => {
    const stubSchool = sinon.stub(ResyncSchoolsService, 'postSchoolResync').resolves({ status: 201, value: {} });
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: {} });
    const change = ['school1_students', { hasNotifications: true }, {}];

    chai.expect((await ResyncLocksService.setHasNotifications('students', _ctx)).status).to.equal(200);
    chai.expect(getChanges()).to.deep.equal([change]);
    chai.expect(stubPost.callCount).to.equal(0);

    // no record; another process can post it at the same time
    for (const rPost of [{ status: 201, value: {} }, conflict]) {
      stubPut.resetHistory();
      stubPut.onFirstCall().resolves(notFound);
      stubPost.resolves(rPost);
      chai.expect((await ResyncLocksService.setHasNotifications('students', _ctx)).status).to.equal(200);
      chai.expect(getChanges()).to.deep.equal([change, change]);
    }
    const record = {
      id: 'school1_students',
      schoolID: 'school1',
      targetServiceName: 'students',
      hasNotifications: false,
      lock: null,
    };
    chai.expect(stubPost.firstCall.args[1]).to.deep.equal(record);
    chai.expect(stubSchool.firstCall.args).to.deep.equal(['school1', _ctx]);

    // failures
    for (const stub of [stubPost, stubSchool]) {
      stubPut.resetHistory();
      stub.resolves(fail);
      chai.expect(await ResyncLocksService.setHasNotifications('students', _ctx)).to.deep.equal(fail);
      chai.expect(stubPut.callCount).to.equal(1);
    }
  }).timeout(10000);

  /**
   * what the timer does: the ones with notifications that no process works on, also after a process has stopped
   */
  it('should get the target services with notifications', async () => {
    const value = [{ schoolID: 'school1', targetServiceName: 'students' }];
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value });
    chai.expect(await ResyncLocksService.getAllWithNotifications(_ctx)).to.deep.equal({ status: 200, value });
    const { filter } = stubRead.firstCall.args[1];
    chai.expect(filter).to.deep.equal({ targetServiceName: { $ne: null }, ...hasNotifications });
  }).timeout(10000);

  /**
   * for its notifications: only when it has some and no other work calls it; what is saved from now on sets them again
   */
  it('should lock a target service for its notifications', async () => {
    const res = await ResyncLocksService.lockForNotifications('students', _ctx);
    const { lockID } = res.value;
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'school1_students', lockID } });
    const objInfo = { hasNotifications: false, lock: { id: lockID, work: 'notify', expiresAt } };
    chai.expect(getChanges()).to.deep.equal([['school1_students', objInfo, { filter: hasNotifications }]]);

    // locked, no record, a failure: it does not wait
    for (const failure of [conflict, notFound, fail]) {
      stubPut.resetHistory();
      stubPut.resolves(failure);
      chai.expect(await ResyncLocksService.lockForNotifications('students', _ctx)).to.deep.equal(failure);
      chai.expect(stubPut.callCount).to.equal(1);
    }
  }).timeout(10000);

  /**
   * for its resync: it waits while its notifications are sent, but not for another process that does its resync
   */
  it('should lock a target service for its resync', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getOne');
    const setWork = (work) => stubRead.resolves({ status: 200, value: { lock: work && { work } } });
    const { Work } = ResyncConstants;

    // free: its notifications do not change
    const res = await ResyncLocksService.lockForResync('students', _ctx);
    const { lockID } = res.value;
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'school1_students', lockID } });
    const objInfo = { lock: { id: lockID, work: 'resync', expiresAt } };
    chai.expect(getChanges()).to.deep.equal([['school1_students', objInfo, { filter: isFree }]]);
    chai.expect(stubRead.callCount).to.equal(0);

    // its notifications are sent now, or they have just ended: it tries again
    for (const work of [Work.Notify, null]) {
      stubPut.resetHistory();
      setWork(work);
      stubPut.onFirstCall().resolves(conflict);
      stubPut.onSecondCall().resolves(conflict);
      chai.expect((await ResyncLocksService.lockForResync('students', _ctx)).status).to.equal(200);
      chai.expect(stubPut.callCount).to.equal(3);
    }

    // another process does its resync; a failure
    stubPut.reset();
    stubPut.resolves(conflict);
    setWork(Work.Resync);
    chai.expect(await ResyncLocksService.lockForResync('students', _ctx)).to.deep.equal(conflict);
    stubRead.resolves(fail);
    chai.expect(await ResyncLocksService.lockForResync('students', _ctx)).to.deep.equal(fail);
    stubPut.resolves(fail);
    chai.expect(await ResyncLocksService.lockForResync('students', _ctx)).to.deep.equal(fail);
    chai.expect(stubPut.callCount).to.equal(3);
  }).timeout(10000);

  /**
   * each step: 5 minutes more, only while it is locked by this work; a failure of the database does not stop the work
   */
  it('should extend a lock', async () => {
    const locked = { id: 'school1_students', lockID: 'L1' };
    const goesOn = { status: 200, value: true };
    chai.expect(await ResyncLocksService.extendLock(locked, _ctx)).to.deep.equal(goesOn);
    const change = ['school1_students', { 'lock.expiresAt': expiresAt }, { filter: { 'lock.id': 'L1' } }];
    chai.expect(getChanges()).to.deep.equal([change]);

    for (const [failure, result] of [
      [conflict, conflict],
      [notFound, notFound],
      [fail, goesOn],
    ]) {
      stubPut.resolves(failure);
      chai.expect(await ResyncLocksService.extendLock(locked, _ctx)).to.deep.equal(result);
    }
  }).timeout(10000);

  /**
   * the end of the work: after a failure it still has notifications
   */
  it('should unlock a target service', async () => {
    const locked = { id: 'school1_students', lockID: 'L1' };
    await ResyncLocksService.unlock(locked, true, _ctx);
    await ResyncLocksService.unlock(locked, false, _ctx);
    const options = { filter: { 'lock.id': 'L1' } };
    chai.expect(getChanges()).to.deep.equal([
      ['school1_students', { lock: null }, options],
      ['school1_students', { lock: null, hasNotifications: true }, options],
    ]);
    stubPut.resolves(conflict);
    chai.expect(await ResyncLocksService.unlock(locked, true, _ctx)).to.deep.equal(conflict);
  }).timeout(10000);
});
