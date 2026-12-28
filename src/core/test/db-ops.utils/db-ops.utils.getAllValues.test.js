const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * the values that a field has in the objects of a filter
 */
describe('DB-Ops Utils getAllValues', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const config = { serviceName: 'service', maxTimeMS: 10000 };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the values, read with the options of the caller and the time limit
   */
  it('should getAllValues with success', async () => {
    // stub: two values
    const collection = { distinct: sinon.stub().resolves(['active', 'pending']) };

    // call: on the primary
    const filter = { filter: { type: 'student' } };
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const res = await DbOpsUtils.getAllValues({ ...config, collection }, 'status', filter, _ctx, options);

    // check
    chai
      .expect(collection.distinct.firstCall.args)
      .to.deep.equal(['status', { type: 'student' }, { readPreference: 'primary', maxTimeMS: 10000 }]);
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.deep.equal(['active', 'pending']);
  }).timeout(10000);

  /**
   * a database error is a server error
   */
  it('should getAllValues fail with an exception', async () => {
    // stub: the database fails
    const collection = { distinct: sinon.stub().rejects(new Error('Test error message')) };

    // call: without options
    const res = await DbOpsUtils.getAllValues({ ...config, collection }, 'status', { filter: {} }, _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('Test error message');
  }).timeout(10000);
});
