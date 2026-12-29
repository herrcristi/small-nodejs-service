const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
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

  before(async function () {});

  beforeEach(async function () {
    sinon.useFakeTimers({ now, toFake: ['Date'] });
    stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { id: 'school1', lastSavedID: 'N1' } });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a school that gets its record: its first resync is in the next 7 days, at a random time
   */
  it('should post a school once', async () => {
    sinon.stub(Math, 'random').returns(0.5);
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: { id: 'school1' } });
    chai.expect((await ResyncSchoolsService.post('school1', _ctx)).status).to.equal(201);
    const resyncAt = '2026-12-31T22:00:00.000Z'; // in 3.5 days
    chai.expect(stubPost.firstCall.args[1]).to.deep.equal({ id: 'school1', resyncAt, lock: null });

    // another process posted it
    stubPost.resolves(conflict);
    chai.expect(await ResyncSchoolsService.post('school1', _ctx)).to.deep.equal({ status: 200, value: false });
    stubPost.resolves(fail);
    chai.expect(await ResyncSchoolsService.post('school1', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the schools whose time has come, and all of them; a deleted school that has no record is not an error
   */
  it('should get the schools and delete one', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'A' }, { id: 'B' }] });
    await ResyncSchoolsService.getAllToSend(_ctx);
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal({ sendAt: { $lte: now.toISOString() } });
    await ResyncSchoolsService.getAllToResync(_ctx);
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal({ resyncAt: { $lte: now.toISOString() } });
    chai.expect(await ResyncSchoolsService.getAllIDs(_ctx)).to.deep.equal({ status: 200, value: ['A', 'B'] });
    stubRead.resolves(fail);
    chai.expect(await ResyncSchoolsService.getAllIDs(_ctx)).to.deep.equal(fail);

    const stubDelete = sinon.stub(DbOpsUtils, 'delete').resolves(notFound);
    chai.expect(await ResyncSchoolsService.delete('A', _ctx)).to.deep.equal({ status: 200, value: false });
    stubDelete.resolves(fail);
    chai.expect(await ResyncSchoolsService.delete('A', _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * saved notifications: sent in a minute; the first ones of a school post its record, also when another process posts
   * it at the same time
   */
  it('should set the time of a school with saved notifications', async () => {
    const saved = { sendAt: '2026-12-28T10:01:00.000Z', lastSavedID: 'N2' };
    await ResyncSchoolsService.setSaved('school1', 'N2', _ctx);
    chai.expect(stubPut.firstCall.args.slice(1, 3)).to.deep.equal(['school1', saved]);

    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: {} });
    stubPut.resetHistory();
    stubPut.onFirstCall().resolves(notFound);
    chai.expect((await ResyncSchoolsService.setSaved('school1', 'N2', _ctx)).status).to.equal(201);
    chai.expect(stubPost.firstCall.args[1]).to.include({ id: 'school1', ...saved });

    stubPost.resolves(conflict);
    stubPut.resetHistory();
    chai.expect((await ResyncSchoolsService.setSaved('school1', 'N2', _ctx)).status).to.equal(200);
    chai.expect(stubPut.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * a school is locked only when no other work has it, or the lock of the other one expired (5 minutes without a step);
   * for a regular work only when its time has come
   */
  it('should lock a school for one work', async () => {
    const res = await ResyncSchoolsService.lock('school1', null, _ctx);
    const { lockID } = res.value;
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'school1', lastSavedID: 'N1', lockID } });
    const [, , change, , , options] = stubPut.firstCall.args;
    chai.expect(change).to.deep.equal({ lock: { id: lockID, expiresAt: '2026-12-28T10:05:00.000Z' } });
    const isFree = [{ lock: null }, { 'lock.expiresAt': { $lt: now.toISOString() } }];
    chai.expect(options).to.deep.equal({ filter: { $or: isFree } });

    await ResyncSchoolsService.lock('school1', 'resyncAt', _ctx);
    const isTime = { $or: isFree, resyncAt: { $lte: now.toISOString() } };
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: isTime });

    // each step: 5 minutes more, only while it is locked by this work
    await ResyncSchoolsService.extendLock(res.value, _ctx);
    chai.expect(stubPut.lastCall.args[2]).to.deep.equal({ 'lock.expiresAt': '2026-12-28T10:05:00.000Z' });
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { 'lock.id': lockID } });

    stubPut.resolves(conflict);
    chai.expect(await ResyncSchoolsService.lock('school1', null, _ctx)).to.deep.equal(conflict);

    // another process has the school, or it was deleted; a failure of the database does not stop the resync
    chai.expect(await ResyncSchoolsService.extendLock(res.value, _ctx)).to.deep.equal(conflict);
    stubPut.resolves(notFound);
    chai.expect(await ResyncSchoolsService.extendLock(res.value, _ctx)).to.deep.equal(notFound);
    stubPut.resolves(fail);
    chai.expect(await ResyncSchoolsService.extendLock(res.value, _ctx)).to.deep.equal({ status: 200, value: true });
  }).timeout(10000);

  /**
   * the end of the work: nothing more to send, or again in 5 minutes; when notifications were saved meanwhile their
   * time is not changed (otherwise they would be forgotten)
   */
  it('should unlock a school with its next times', async () => {
    const lockedSchool = { id: 'school1', lastSavedID: 'N1', lockID: 'L1' };

    // everything was sent
    const res = await ResyncSchoolsService.unlock(lockedSchool, { isSent: true }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { isSavedMeanwhile: false } });
    chai.expect(stubPut.firstCall.args[2]).to.deep.equal({ lock: null, sendAt: null });
    chai.expect(stubPut.firstCall.args[5]).to.deep.equal({ filter: { 'lock.id': 'L1', lastSavedID: 'N1' } });

    // a resync, with a failure; nothing was ever saved
    stubPut.resetHistory();
    const { ResyncRetryDelay } = ResyncConstants;
    const failed = { isSent: false, resyncDelay: ResyncRetryDelay };
    await ResyncSchoolsService.unlock({ ...lockedSchool, lastSavedID: undefined }, failed, _ctx);
    const sendAt = '2026-12-28T10:05:00.000Z';
    const resyncAt = '2026-12-29T10:00:00.000Z';
    chai.expect(stubPut.firstCall.args[2]).to.deep.equal({ lock: null, sendAt, resyncAt });
    chai.expect(stubPut.firstCall.args[5].filter.lastSavedID).to.equal(null);

    // others were saved meanwhile
    stubPut.resetHistory();
    stubPut.onFirstCall().resolves(conflict);
    const resSaved = await ResyncSchoolsService.unlock(lockedSchool, { isSent: true }, _ctx);
    chai.expect(resSaved).to.deep.equal({ status: 200, value: { isSavedMeanwhile: true } });
    chai.expect(stubPut.secondCall.args[2]).to.deep.equal({ lock: null });
    chai.expect(stubPut.secondCall.args[5]).to.deep.equal({ filter: { 'lock.id': 'L1' } });

    // another process has the school, a failure of the database
    for (const failure of [conflict, fail]) {
      stubPut.resolves(failure);
      chai.expect(await ResyncSchoolsService.unlock(lockedSchool, { isSent: true }, _ctx)).to.deep.equal(failure);
    }
  }).timeout(10000);
});
