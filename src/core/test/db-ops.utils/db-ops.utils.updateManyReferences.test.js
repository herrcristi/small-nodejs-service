const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * the referenced objects updated by updateManyReferences and updateManyReferencesID are tested with the database (npm
 * run testdb, functional.database.test.js); here only the calls of an update in parts, and a database that fails
 */
describe('DB-Ops Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * many objects: one update for each IDsChunkSize of them; the answer has all of them
   */
  it('should updateManyReferences some objects at a time', async () => {
    sinon.stub(DbOpsUtils.Constants, 'IDsChunkSize').value(2);

    // stub: 5 objects have an older school; the third part fails the second time
    const ids = ['own1', 'own2', 'own3', 'own4', 'own5'];
    const cursor = { toArray: async () => ids.map((id) => ({ id })) };
    ['project', 'sort', 'limit'].forEach((fn) => (cursor[fn] = () => cursor));
    const updateMany = sinon.stub().callsFake(async (filter) => ({ modifiedCount: filter.$and[1].id.$in.length }));
    updateMany.onCall(5).rejects(new Error('Test exception'));
    const config = { serviceName: 'service', maxTimeMS: 30000, collection: { find: () => cursor, updateMany } };
    const objInfo = { id: 'id1', name: 'name', modifiedCount: 2 };

    // call
    const res = await DbOpsUtils.updateManyReferences(config, { fieldName: 'schools[]' }, objInfo, _ctx);

    // check: three updates, each one with its own time limit
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 5, ids]);
    const parts = updateMany.args.map(([filter]) => filter.$and[1].id.$in);
    chai.expect(parts).to.deep.equal([['own1', 'own2'], ['own3', 'own4'], ['own5']]);
    chai.expect(updateMany.args.map(([, , options]) => options.maxTimeMS)).to.deep.equal([30000, 30000, 30000]);

    // a part that fails: the failure is returned
    const resFailed = await DbOpsUtils.updateManyReferences(config, { fieldName: 'schools[]' }, objInfo, _ctx);
    chai.expect([resFailed.status, resFailed.error.message]).to.deep.equal([500, 'Test exception']);
  }).timeout(10000);

  /**
   * very many objects: MaxIDs ids are read each time, the next ones after the last id; fewer than MaxIDs are the last ones
   */
  it('should updateManyReferences of very many objects', async () => {
    sinon.stub(DbOpsUtils.Constants, 'MaxIDs').value(2);

    // stub: 3 objects reference the school
    const cursor = {
      toArray: sinon
        .stub()
        .onFirstCall()
        .resolves([{ id: 'own1' }, { id: 'own2' }])
        .onSecondCall()
        .resolves([{ id: 'own3' }]),
    };
    ['project', 'sort', 'limit'].forEach((fn) => (cursor[fn] = sinon.stub().returns(cursor)));
    const find = sinon.stub().returns(cursor);
    const updateMany = sinon.stub().callsFake(async (filter) => ({ modifiedCount: filter.$and[1].id.$in.length }));
    const config = { serviceName: 'service', maxTimeMS: 30000, collection: { find, updateMany } };

    // call
    const objInfo = { id: 'id1', name: 'name' };
    const res = await DbOpsUtils.updateManyReferences(config, { fieldName: 'schools[]' }, objInfo, _ctx);

    // check
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 3, ['own1', 'own2', 'own3']]);
    const filter = { 'schools.id': 'id1' };
    const nextFilter = { $and: [filter, { id: { $gt: 'own2' } }] };
    chai.expect(find.args.map(([idsFilter]) => idsFilter)).to.deep.equal([filter, nextFilter]);
    chai.expect(cursor.sort.args).to.deep.equal([[{ id: 1 }], [{ id: 1 }]]);
  }).timeout(10000);

  /**
   * very many objects, and the caller does not need their ids: all of them are updated, only their count is returned
   */
  it('should not return the ids when the caller does not need them', async () => {
    sinon.stub(DbOpsUtils.Constants, 'MaxIDs').value(2);

    // stub: 3 objects reference the school, one of them was changed meanwhile
    const cursor = { toArray: sinon.stub() };
    ['project', 'sort', 'limit'].forEach((fn) => (cursor[fn] = () => cursor));
    const updateMany = sinon.stub();
    const config = { serviceName: 'service', maxTimeMS: 30000, collection: { find: () => cursor, updateMany } };
    const ref = { fieldName: 'schools[]' };
    const objInfo = { id: 'id1', name: 'name', modifiedCount: 2 };

    for (const fn of ['updateManyReferences', 'deleteManyReferences']) {
      for (const options of [{ withoutIDs: true }, undefined]) {
        cursor.toArray.reset();
        cursor.toArray.onCall(0).resolves([{ id: 'own1' }, { id: 'own2' }]);
        cursor.toArray.onCall(1).resolves([{ id: 'own3' }]);
        updateMany.reset();
        updateMany.onCall(0).resolves({ modifiedCount: 2 });
        updateMany.onCall(1).resolves({ modifiedCount: 0 });

        // call
        const res = await DbOpsUtils[fn](config, ref, objInfo, _ctx, options);

        // check
        const ids = options ? undefined : ['own1', 'own2', 'own3'];
        chai.expect([res.status, res.value, res.ids], fn).to.deep.equal([200, 2, ids]);
        const parts = updateMany.args.map(([filter]) => filter.$and[1].id.$in);
        chai.expect(parts, fn).to.deep.equal([['own1', 'own2'], ['own3']]);
      }
    }
  }).timeout(10000);

  /**
   * the objects that have the reference get a higher modifiedCount, or keep it (a resync)
   */
  it('should keep the modifiedCount of the objects that have the reference', async () => {
    // stub: one object references the student
    const cursor = { toArray: async () => [{ id: 'own1' }] };
    ['project', 'sort', 'limit'].forEach((fn) => (cursor[fn] = () => cursor));
    const updateMany = sinon.stub().resolves({ modifiedCount: 1 });
    const config = { serviceName: 'service', maxTimeMS: 30000, collection: { find: () => cursor, updateMany } };
    const ref = { fieldName: 'students[]' };

    const cases = [
      { options: undefined, $inc: { modifiedCount: 1 } },
      { options: { keepModifiedCount: true }, $inc: undefined },
    ];
    for (const { options, $inc } of cases) {
      // call
      updateMany.resetHistory();
      await DbOpsUtils.updateManyReferencesID(config, ref, 'old1', 'user1', _ctx, options);
      await DbOpsUtils.deleteManyReferences(config, ref, { id: 'user1' }, _ctx, options);

      // check
      chai.expect(updateMany.args.map(([, update]) => update.$inc)).to.deep.equal([$inc, $inc]);
    }
  }).timeout(10000);

  /**
   * updateManyReferences exception
   */
  it('should updateManyReferences exception', async () => {
    // stub: the database fails
    const collection = { find: sinon.stub().throws(new Error('Test exception')) };
    const config = { serviceName: 'service', collection };
    const ref = { fieldName: 'schools[]' };
    const objInfo = { id: 'id1', name: 'name' };

    // call
    const res = await DbOpsUtils.updateManyReferences(config, ref, objInfo, _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.include('Test exception');
  }).timeout(10000);

  /**
   * updateManyReferencesID exception
   */
  it('should updateManyReferencesID exception', async () => {
    // stub: the database fails
    const collection = { find: sinon.stub().throws(new Error('Test exception')) };
    const config = { serviceName: 'service', collection };

    // call
    const res = await DbOpsUtils.updateManyReferencesID(config, { fieldName: 'students[]' }, 'old1', 'user1', _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.include('Test exception');
  }).timeout(10000);
});
