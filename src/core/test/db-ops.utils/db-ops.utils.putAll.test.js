const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * set the same fields in all the objects of a filter
 */
describe('DB-Ops Utils putAll', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const config = { serviceName: 'service', maxTimeMS: 10000 };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the objects of the filter are changed and count their change, the answer is how many
   */
  it('should putAll with success', async () => {
    // stub: two objects changed
    const collection = { updateMany: sinon.stub().resolves({ modifiedCount: 2 }) };

    // call
    const filter = { filter: { status: 'pending' } };
    const res = await DbOpsUtils.putAll({ ...config, collection }, filter, { status: 'active' }, _ctx);

    // check: the filter as it is, the fields, the count of each object, the time limit
    const [findFilter, update, options] = collection.updateMany.firstCall.args;
    chai.expect(findFilter).to.deep.equal({ status: 'pending' });
    chai.expect(update).to.deep.equal({
      $set: { status: 'active', lastModifiedTimestamp: update.$set.lastModifiedTimestamp },
      $inc: { modifiedCount: 1 },
    });
    chai.expect(options).to.deep.equal({ maxTimeMS: 10000 });
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.equal(2);
  }).timeout(10000);

  /**
   * without a filter nothing is changed (it would change the whole collection)
   */
  it('should putAll refuse a missing or an empty filter', async () => {
    // stub: no change is expected
    const collection = { updateMany: sinon.stub() };

    // a missing filter, an empty filter: refused
    for (const filter of [undefined, {}, { filter: {} }]) {
      const res = await DbOpsUtils.putAll({ ...config, collection }, filter, { status: 'active' }, _ctx);
      chai.expect(res.status).to.equal(400);
      chai.expect(res.error.message).to.equal('Put all requires a filter');
    }

    // check: nothing was changed
    chai.expect(collection.updateMany.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a database error is a server error
   */
  it('should putAll fail with an exception', async () => {
    // stub: the database fails
    const collection = { updateMany: sinon.stub().rejects(new Error('Test error message')) };

    // call
    const filter = { filter: { status: 'pending' } };
    const res = await DbOpsUtils.putAll({ ...config, collection }, filter, { status: 'active' }, _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('Test error message');
  }).timeout(10000);
});
