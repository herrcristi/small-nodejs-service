const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');

/**
 * when each school is resynced
 */
describe('Resync Schools Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en' };
  const now = new Date('2026-12-28T10:00:00.000Z');
  const conflict = { status: 409, error: { message: 'Conflict' } };
  const notFound = { status: 404, error: { message: 'Not found' } };
  const fail = { status: 500, error: { message: 'Database failure' } };
  let stubPut = null;

  const isTime = { lastResyncTimestamp: { $lte: '2026-12-21T10:00:00.000Z' } }; // 7 days ago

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
   * a school that gets its record: its first resync is in the next 7 days, at a random time
   */
  it('should post a school once', async () => {
    sinon.stub(Math, 'random').returns(0.5);
    const stubPost = sinon.stub(DbOpsUtils, 'post').resolves({ status: 201, value: { id: 'school1' } });
    chai.expect((await ResyncSchoolsService.postSchoolResync('school1', _ctx)).status).to.equal(201);
    const lastResyncTimestamp = '2026-12-24T22:00:00.000Z'; // 3.5 days ago: the next one is in 3.5 days
    const record = { id: 'school1', waitingResyncTimestamp: null, lastResyncTimestamp };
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
   * the schools whose time has come, and all of them; a deleted school loses its records, also the ones of its target
   * services, and a school without a record is not an error
   */
  it('should get the schools and delete one', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'A' }, { id: 'B' }] });
    await ResyncSchoolsService.getAllSchoolsToResync(_ctx);
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal({ waitingResyncTimestamp: null, ...isTime });
    chai.expect(await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).to.deep.equal({ status: 200, value: ['A', 'B'] });
    chai.expect(stubRead.lastCall.args[1].filter).to.deep.equal({ schoolID: null });
    stubRead.resolves(fail);
    chai.expect(await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).to.deep.equal(fail);

    const stubDelete = sinon.stub(DbOpsUtils, 'deleteAll');
    for (const [count, value] of [
      [7, true],
      [0, false],
    ]) {
      stubDelete.resolves({ status: 200, value: count });
      chai.expect(await ResyncSchoolsService.deleteSchoolResync('A', _ctx)).to.deep.equal({ status: 200, value });
    }
    chai.expect(stubDelete.lastCall.args[1]).to.deep.equal({ filter: { $or: [{ id: 'A' }, { schoolID: 'A' }] } });
    stubDelete.resolves(fail);
    chai.expect(await ResyncSchoolsService.deleteSchoolResync('A', _ctx)).to.deep.equal(fail);

    // without an id nothing is deleted
    stubDelete.resetHistory();
    chai.expect((await ResyncSchoolsService.deleteSchoolResync(undefined, _ctx)).status).to.equal(400);
    chai.expect(stubDelete.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the next school that waits: the one that waits the longest
   */
  it('should get the next school that waits for a resync', async () => {
    const stubRead = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [{ id: 'B' }] });
    const res = await ResyncSchoolsService.getNextSchoolWaitingForResync(['A'], _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { id: 'B' } });
    const { filter, sort, limit } = stubRead.firstCall.args[1];
    chai.expect(filter).to.deep.equal({ id: { $nin: ['A'] }, waitingResyncTimestamp: { $ne: null } });
    chai.expect([sort, limit]).to.deep.equal([{ waitingResyncTimestamp: 1 }, 1]);

    // none, a failure
    stubRead.resolves({ status: 200, value: [] });
    const rNone = await ResyncSchoolsService.getNextSchoolWaitingForResync([], _ctx);
    chai.expect(rNone).to.deep.equal({ status: 200, value: null });
    stubRead.resolves(fail);
    chai.expect(await ResyncSchoolsService.getNextSchoolWaitingForResync([], _ctx)).to.deep.equal(fail);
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
   * the end of a resync: when another one was saved meanwhile the school has another time, and it still waits
   */
  it('should set the end of the resync of a school', async () => {
    const waitingResyncTimestamp = '2026-12-28T09:00:00.000Z';
    const stubOne = sinon.stub(DbOpsUtils, 'getOne').resolves({ status: 200, value: { waitingResyncTimestamp } });
    const rWaiting = await ResyncSchoolsService.getSchoolWaitingResyncTimestamp('A', _ctx);
    chai.expect(rWaiting).to.deep.equal({ status: 200, value: waitingResyncTimestamp });
    stubOne.resolves(notFound);
    chai.expect(await ResyncSchoolsService.getSchoolWaitingResyncTimestamp('A', _ctx)).to.deep.equal(notFound);

    const objInfo = { waitingResyncTimestamp: null, lastResyncTimestamp: now.toISOString() };
    const end = async () => await ResyncSchoolsService.endSchoolResync('A', waitingResyncTimestamp, objInfo, _ctx);
    chai.expect((await end()).status).to.equal(200);
    chai.expect(stubPut.lastCall.args.slice(1, 3)).to.deep.equal(['A', objInfo]);
    chai.expect(stubPut.lastCall.args[5]).to.deep.equal({ filter: { waitingResyncTimestamp } });
    stubPut.resolves(conflict);
    chai.expect(await end()).to.deep.equal(conflict);
  }).timeout(10000);
});
