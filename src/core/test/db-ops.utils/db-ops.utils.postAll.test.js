const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * insert several objects in one call
 */
describe('DB-Ops Utils postAll', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const config = { serviceName: 'service', maxTimeMS: 10000 };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the objects are inserted in one call, each one as a post would do it: its id, its timestamps, its count
   */
  it('should postAll with success', async () => {
    // stub: both inserted
    const collection = { insertMany: sinon.stub().resolves({ insertedCount: 2 }) };

    // call: an object with its id, another one without
    const objs = [{ id: 'id1', name: 'Mathematics' }, { name: 'Physics' }];
    const res = await DbOpsUtils.postAll({ ...config, collection }, objs, _ctx);

    // check: one call, with its time limit
    chai.expect(collection.insertMany.callCount).to.equal(1);
    chai.expect(collection.insertMany.firstCall.args[1]).to.deep.equal({ maxTimeMS: 10000 });

    // check: the inserted objects
    chai.expect(res.status).to.equal(201);
    const [mathematics, physics] = res.value;
    chai.expect(mathematics.id).to.equal('id1');
    chai.expect(physics.id).to.be.a('string').that.is.not.empty;
    for (const obj of res.value) {
      chai.expect(obj.createdTimestamp).to.be.a('string');
      chai.expect(obj.lastModifiedTimestamp).to.equal(obj.createdTimestamp);
      chai.expect(obj.modifiedCount).to.equal(1);
    }
  }).timeout(10000);

  /**
   * a database error is a server error
   */
  it('should postAll fail with an exception', async () => {
    // stub: the database fails
    const collection = { insertMany: sinon.stub().rejects(new Error('Test error message')) };

    // call
    const res = await DbOpsUtils.postAll({ ...config, collection }, [{ name: 'Mathematics' }], _ctx);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('Test error message');
  }).timeout(10000);
});
