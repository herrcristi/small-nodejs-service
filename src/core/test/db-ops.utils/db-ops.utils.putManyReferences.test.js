const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * the references written by putManyReferences are tested with the database (npm run testdb,
 * functional.database.test.js); here only how the update of the older ones is split
 */
describe('DB-Ops Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const ref = { fieldName: 'groups[]' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the older references to many objects: MaxUpdateObjs of them in one update, fewer when they are large
   */
  it('should putManyReferences some references in one update', async () => {
    sinon.stub(DbOpsUtils.Constants, 'MaxUpdateObjs').value(2);
    sinon.stub(DbOpsUtils.Constants, 'MaxUpdateSize').value(1000);

    // stub: B is larger than an update, alone in its own; C and D fit in one, E is one too many
    const collection = { bulkWrite: sinon.stub().resolves({ modifiedCount: 3 }) };
    const config = { serviceName: 'service', maxTimeMS: 30000, collection };
    const groups = ['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, name: `Name ${id}`, modifiedCount: 2 }));
    groups[1].description = 'x'.repeat(2000);

    // call
    const referencedObjs = groups.map((objInfo) => ({ objInfo }));
    const res = await DbOpsUtils.putManyReferences(config, ref, referencedObjs, _ctx);

    // check: one call, with an update for each part
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 3, []]);
    chai.expect(collection.bulkWrite.callCount).to.equal(1);
    const [operations, options] = collection.bulkWrite.firstCall.args;
    chai.expect(options).to.deep.equal({ ordered: false, maxTimeMS: 30000 });
    const parts = operations.map(({ updateMany }) => updateMany.filter.groups.$elemMatch.id.$in);
    chai.expect(parts).to.deep.equal([['A'], ['B'], ['C', 'D'], ['E']]);

    // the update of C and D: only the older ones are written, the objects that have them are not changed themselves
    const older = { modifiedCount: { $not: { $gte: 2 } } };
    chai.expect(operations[2].updateMany).to.deep.equal({
      filter: {
        groups: {
          $elemMatch: {
            id: { $in: ['C', 'D'] },
            $or: [
              { id: 'C', ...older },
              { id: 'D', ...older },
            ],
          },
        },
      },
      update: { $set: { 'groups.$[ref0]': groups[2], 'groups.$[ref1]': groups[3] } },
      arrayFilters: [
        { 'ref0.id': 'C', 'ref0.modifiedCount': older.modifiedCount },
        { 'ref1.id': 'D', 'ref1.modifiedCount': older.modifiedCount },
      ],
    });
  }).timeout(10000);

  /**
   * the ids of the changed objects (the ones that lose a reference, get it, or have an older one) are found by the uuid
   * that is written with each change
   */
  it('should putManyReferences and return the changed ids', async () => {
    // stub: two objects have an older group
    const cursor = { toArray: async () => [{ id: 'own1' }, { id: 'own2' }] };
    ['project', 'sort', 'limit'].forEach((fn) => (cursor[fn] = () => cursor));
    const find = sinon.stub().returns(cursor);
    const bulkWrite = sinon.stub().resolves({ modifiedCount: 2 });
    const config = { serviceName: 'service', maxTimeMS: 30000, collection: { bulkWrite, find } };
    const referencedObjs = [{ objInfo: { id: 'A', modifiedCount: 2 }, targetsIDs: ['own1'] }];

    // call
    const options = { increaseModifiedCount: true };
    const res = await DbOpsUtils.putManyReferences(config, ref, referencedObjs, _ctx, options);
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 2, ['own1', 'own2']]);

    // check
    const getUpdates = () => bulkWrite.lastCall.args[0].map(({ updateMany }) => updateMany.update);
    const [{ lastChangedUuid }] = getUpdates().map(({ $set }) => $set);
    const $inc = { modifiedCount: 1 };
    chai.expect(getUpdates()).to.deep.equal([
      { $set: { lastChangedUuid }, $inc, $pull: { groups: { id: 'A' } } },
      { $set: { lastChangedUuid }, $inc, $push: { groups: referencedObjs[0].objInfo } },
      { $set: { 'groups.$[ref0]': referencedObjs[0].objInfo, lastChangedUuid }, $inc },
    ]);
    const [filter, readOptions] = find.firstCall.args;
    chai.expect(filter).to.deep.equal({ lastChangedUuid });
    chai.expect(readOptions).to.deep.equal({ readPreference: 'primary', maxTimeMS: 30000 });

    // another call has another uuid; nothing changed: nothing is read
    find.resetHistory();
    bulkWrite.resolves({ modifiedCount: 0 });
    const resNone = await DbOpsUtils.putManyReferences(config, ref, referencedObjs, _ctx, options);
    chai.expect([resNone.value, resNone.ids, find.callCount]).to.deep.equal([0, [], 0]);
    chai.expect(getUpdates()[0].$set.lastChangedUuid).to.not.equal(lastChangedUuid);
  }).timeout(10000);
});
