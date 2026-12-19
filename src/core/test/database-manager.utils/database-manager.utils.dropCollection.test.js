const chai = require('chai');
const sinon = require('sinon');

const DatabaseManagerUtils = require('../../utils/database-manager.utils.js');

describe('Database Manager Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * a database of the tests: drop answers what the driver answers for each collection
   * dropped: { students_school1: true } -> true for it, false for a collection that does not exist
   */
  const getDatabase = (dropped) => ({
    collection: (name) => ({ drop: sinon.stub().resolves(!!dropped[name]) }),
  });

  /**
   * drop a collection: its indexes are added again when it is used later; a collection that does not exist is not an
   * error (false)
   */
  it('should drop a collection and add its indexes again when it is used later', async () => {
    const db = getDatabase({ students_school1: true });

    // the collection is used: its indexes are added once
    chai.expect(await DatabaseManagerUtils.addIndexes(db, 'students_school1', _ctx)).to.equal(true);
    chai.expect(await DatabaseManagerUtils.addIndexes(db, 'students_school1', _ctx)).to.equal(false);

    // call
    const res = await DatabaseManagerUtils.dropCollection(db, 'students_school1', _ctx);

    // check: dropped, its indexes are added again at its next use
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(await DatabaseManagerUtils.addIndexes(db, 'students_school1', _ctx)).to.equal(true);

    // case: a collection that does not exist (never used here)
    const resMissing = await DatabaseManagerUtils.dropCollection(db, 'students_school2', _ctx);
    chai.expect(resMissing).to.deep.equal({ status: 200, value: false });

    // case: a database whose collections were never used in this process
    const otherDB = { ...getDatabase({ classes_school1: true }), toString: () => 'other database' };
    const resOther = await DatabaseManagerUtils.dropCollection(otherDB, 'classes_school1', _ctx);
    chai.expect(resOther).to.deep.equal({ status: 200, value: true });
  }).timeout(10000);

  /**
   * no database, or the drop fails: the error (500)
   */
  it('should drop fail without a database or when the database fails', async () => {
    // case: no database
    const resNone = await DatabaseManagerUtils.dropCollection(null, 'students_school1', _ctx);
    chai.expect(resNone.status).to.equal(500);
    chai.expect(resNone.error.message).to.equal('No database to drop students_school1');

    // case: the database fails
    const db = { collection: () => ({ drop: sinon.stub().rejects(new Error('Connection lost')) }) };
    const res = await DatabaseManagerUtils.dropCollection(db, 'students_school1', _ctx);
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message).to.equal('Failed to drop students_school1');
  }).timeout(10000);
});
