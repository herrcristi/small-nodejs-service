const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const UsersReferencesService = require('../../../services/users/users.references.service.js');
const UsersService = require('../../../services/users/users.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the schools of the users: how its work ends; what it updates is tested with the database
 * (functional.resync.test.js)
 */
describe('Resync Schools', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'A' };
  const portalCtx = { ..._ctx, tenantID: 'portal' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const none = { status: 200, value: [] };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  const schoolA = { id: 'A', name: 'North', status: 'active', modifiedCount: 5 };
  const portal = { id: 'portal', name: 'Portal School', status: 'active', modifiedCount: 1 };

  // the stubs of each test
  let stubByIDs = null;
  let stubSchools = null;
  let stubUsers = null;
  let stubUpdate = null;
  let stubRemove = null;
  let stubPending = null;

  const resync = async (info, ctx, putJob) => await TestsUtils.resync(UsersReferencesService, info, ctx, putJob);
  const getInfo = (referenceIDs) => ({ referenceServiceName: 'schools', referenceIDs });

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(SchoolsRest, 'getPortalSchoolID').returns('portal');
    sinon.stub(SchoolsRest, 'isPortalTenant').callsFake((ctx) => ctx.tenantID === 'portal');

    // the schools that exist
    const schools = [portal, schoolA];
    stubByIDs = sinon.stub(SchoolsRest, 'getAllByIDs').callsFake(async (ids) => {
      return { status: 200, value: schools.filter(({ id }) => ids.includes(id)) };
    });
    stubSchools = sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [{ id: 'portal' }, { id: 'A' }] });

    // the users: each write changes 10 of them, and a deleted school has 2 pending ones
    stubUsers = sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    stubUpdate = sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 10 });
    stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 10 });
    stubPending = sinon.stub(UsersService, 'deletePendingOfSchool').resolves({ status: 200, value: ['U1', 'U2'] });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * some schools, by their ids: a changed one is updated in its users; one that is not found was deleted, so its
   * pending users are removed and the other ones lose it
   */
  it('should resync some schools', async () => {
    const res = await resync(getInfo(['A', 'gone']), portalCtx);
    chai.expect(res).to.deep.equal({ state: 'success', count: 10 + 2 + 10, updatesCount: 2 });

    // the schools, as they are now
    const [ids, projection, , options] = stubByIDs.firstCall.args;
    chai.expect(ids).to.deep.equal(['A', 'gone']);
    const fields = { id: 1, name: 1, type: 1, status: 1, createdTimestamp: 1, modifiedCount: 1, _id: 0 };
    chai.expect(projection).to.deep.equal(fields);
    chai.expect(options).to.deep.equal(readPrimary);

    // the users
    const getWrites = (stub) => stub.args.map(([config, ref, objInfo]) => [config.serviceName, ref.fieldName, objInfo]);
    chai.expect(getWrites(stubUpdate)).to.deep.equal([['users', 'schools[]', schoolA]]);
    chai.expect(getWrites(stubRemove)).to.deep.equal([['users', 'schools[]', { id: 'gone' }]]);
    chai.expect(stubPending.args.map(([, id]) => id)).to.deep.equal(['gone']);

    // a school can have very many users: their ids are not asked
    const writeOptions = [...stubUpdate.args, ...stubRemove.args].map((args) => args[4]);
    chai.expect(writeOptions).to.deep.equal([{ withoutIDs: true }, { withoutIDs: true }]);
  }).timeout(10000);

  /**
   * a school updates only its own users
   */
  it('should resync the users of a school', async () => {
    const res = await resync({}, _ctx);
    chai.expect(res).to.deep.equal({ state: 'success', count: 10, updatesCount: 1 });
    chai.expect(stubUpdate.args.map(([, , objInfo]) => objInfo)).to.deep.equal([schoolA]);
    chai.expect([stubSchools.callCount, stubUsers.callCount]).to.deep.equal([0, 0]);
  }).timeout(10000);

  /**
   * the Portal School updates its own users, then the users that still have a deleted school; a school that was created
   * meanwhile is not taken for a deleted one
   */
  it('should find the deleted schools in the Portal School', async () => {
    // stub: the school A is new, it is not in the list yet
    stubSchools.resolves({ status: 200, value: [{ id: 'portal' }] });
    const jane = { id: 'jane', schools: [{ id: 'A' }, { id: 'gone' }] };
    const john = { id: 'john', schools: [{ id: 'portal' }, { id: 'gone' }] };
    stubUsers.onCall(0).resolves({ status: 200, value: [jane] });
    stubUsers.onCall(1).resolves({ status: 200, value: [john] });

    const res = await resync({}, portalCtx);
    chai.expect([res.state, res.count]).to.deep.equal(['success', 10 + 10 + 12]);
    chai.expect(stubUpdate.args.map(([, , objInfo]) => objInfo)).to.deep.equal([portal, schoolA]);
    chai.expect(stubRemove.args.map(([, , objInfo]) => objInfo)).to.deep.equal([{ id: 'gone' }]); // once
    const [, filter, , , options] = stubUsers.firstCall.args;
    chai.expect(filter.filter).to.deep.equal({ schools: { $elemMatch: { id: { $nin: ['portal'] } } } });
    chai.expect(options).to.deep.equal(readPrimary);
  }).timeout(10000);

  /**
   * the job is cancelled: the next schools are not done
   */
  it('should stop when the job is cancelled', async () => {
    const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
    const res = await resync(getInfo(['A', 'gone']), portalCtx, () => cancelled);
    chai.expect([res.state, res.updatesCount]).to.deep.equal(['failed', 1]);
    chai.expect([stubUpdate.callCount, stubPending.callCount]).to.deep.equal([1, 0]);

    // the Portal School does not search the deleted ones
    chai.expect((await resync({}, portalCtx, () => cancelled)).state).to.equal('failed');
    chai.expect(stubSchools.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a step that fails, or throws, ends the work and the job; no school is taken for a deleted one
   */
  it('should fail when a step fails', async () => {
    const getState = async (info, ctx = portalCtx) => (await resync(info, ctx)).state;
    const getWrites = () => [stubUpdate.callCount, stubPending.callCount, stubRemove.callCount];

    // the schools are not read, or the read throws: nothing is written
    stubByIDs.resolves(error);
    chai.expect(await getState(getInfo(['A']))).to.equal('failed');
    stubByIDs.rejects(new Error('Failed'));
    chai.expect(await getState({}, _ctx)).to.equal('failed');
    chai.expect(getWrites()).to.deep.equal([0, 0, 0]);

    // the search of the deleted schools: their list, then the users
    stubByIDs.resolves({ status: 200, value: [portal] });
    stubSchools.resolves(error);
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(stubUsers.callCount).to.equal(0);
    stubSchools.resolves({ status: 200, value: [{ id: 'portal' }] });
    stubUsers.resolves(error);
    chai.expect(await getState({})).to.equal('failed');
    chai.expect(getWrites()).to.deep.equal([2, 0, 0]);

    // the users are not updated, or the pending ones are not removed: the other users keep the school for the next time
    stubUpdate.resolves(error);
    chai.expect(await getState(getInfo(['portal']))).to.equal('failed');
    stubRemove.resolves(error);
    chai.expect(await getState(getInfo(['gone']))).to.equal('failed');
    chai.expect(getWrites()).to.deep.equal([3, 1, 1]);
    stubPending.resolves(error);
    chai.expect(await getState(getInfo(['gone']))).to.equal('failed');
    chai.expect(getWrites()).to.deep.equal([3, 2, 1]);
  }).timeout(10000);
});
