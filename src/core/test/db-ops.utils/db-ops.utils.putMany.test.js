const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * change several objects in one call, each one with its own fields
 */
describe('DB-Ops Utils putMany', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const config = { serviceName: 'service', maxTimeMS: 10000 };
  const changes = [
    { id: 'jane', modifiedCount: 5, objInfo: { classes: [{ id: 'math' }] } },
    { id: 'john', modifiedCount: 1, objInfo: { classes: [] } },
  ];

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * each object only as it was read (its modifiedCount); value is how many were written, ids are all the modified ones
   */
  it('should putMany with success', async () => {
    // stub: john was changed meanwhile
    const collection = { bulkWrite: sinon.stub().resolves({ modifiedCount: 1 }) };

    // call
    const res = await DbOpsUtils.putMany({ ...config, collection }, changes, _ctx);

    // check
    const [operations, options] = collection.bulkWrite.firstCall.args;
    const { lastModifiedTimestamp } = operations[0].updateOne.update.$set;
    chai.expect(new Date(lastModifiedTimestamp).toISOString()).to.equal(lastModifiedTimestamp);
    chai.expect(operations).to.deep.equal([
      {
        updateOne: {
          filter: { id: 'jane', modifiedCount: 5 },
          update: { $set: { classes: [{ id: 'math' }], lastModifiedTimestamp }, $inc: { modifiedCount: 1 } },
        },
      },
      {
        updateOne: {
          filter: { id: 'john', modifiedCount: 1 },
          update: { $set: { classes: [], lastModifiedTimestamp }, $inc: { modifiedCount: 1 } },
        },
      },
    ]);
    chai.expect(options).to.deep.equal({ ordered: false, maxTimeMS: 10000 });
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.equal(1);
    chai.expect(res.ids).to.deep.equal(['jane', 'john']);
  }).timeout(10000);

  /**
   * an object that shows the same as before: its own modifiedCount and lastModifiedTimestamp stay, it is not in ids
   */
  it('should putMany an object that is not modified', async () => {
    const collection = { bulkWrite: sinon.stub().resolves({ modifiedCount: 2 }) };
    const [jane, john] = changes;
    const res = await DbOpsUtils.putMany({ ...config, collection }, [jane, { ...john, isModified: false }], _ctx);
    const [, johnOperation] = collection.bulkWrite.firstCall.args[0];
    chai.expect(johnOperation).to.deep.equal({
      updateOne: { filter: { id: 'john', modifiedCount: 1 }, update: { $set: { classes: [] } } },
    });
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 2, ['jane']]);
  }).timeout(10000);

  /**
   * no changes: the database is not called (it refuses an empty write)
   */
  it('should putMany without changes', async () => {
    const collection = { bulkWrite: sinon.stub() };
    const res = await DbOpsUtils.putMany({ ...config, collection }, [], _ctx);
    chai.expect([res.status, res.value, res.ids]).to.deep.equal([200, 0, []]);
    chai.expect(collection.bulkWrite.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a database error is a server error
   */
  it('should putMany fail with an exception', async () => {
    const collection = { bulkWrite: sinon.stub().rejects(new Error('Test error message')) };
    const res = await DbOpsUtils.putMany({ ...config, collection }, changes, _ctx);
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('Test error message');
  }).timeout(10000);
});
