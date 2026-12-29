const sinon = require('sinon');
const chai = require('chai');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');

describe('Resync Database', function () {
  const _ctx = { reqID: 'testReq', tenantID: 'school1', lang: 'en', service: 'Resync' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the collection of the notifications is per tenant, the one of the schools is one for all of them
   */
  it('should add the indexes of the collections', async () => {
    // no school
    chai.expect(await ResyncDatabase.collection({ ..._ctx, tenantID: undefined })).to.equal(null);

    // stub
    const collection = { createIndex: sinon.stub().resolves() };
    const db = { collection: sinon.stub().returns(collection) };
    sinon.stub(DBMgr, 'connect').resolves(db);
    const stubIndexes = sinon.stub(DBMgr, 'addIndexes').resolves(true);
    await ResyncDatabase.init(_ctx);

    // the notifications: the database removes the old ones
    chai.expect(await ResyncDatabase.collection(_ctx)).to.equal(collection);
    chai.expect(stubIndexes.lastCall.args[1]).to.equal('resync_school1');
    chai.expect(collection.createIndex.args).to.deep.equal([
      [{ id: 1 }, { unique: true }],
      [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
    ]);

    // the schools
    collection.createIndex.resetHistory();
    chai.expect(await ResyncDatabase.schoolsCollection(_ctx)).to.equal(collection);
    chai.expect(stubIndexes.lastCall.args[1]).to.equal('resync-schools');
    chai.expect(collection.createIndex.args).to.deep.equal([[{ id: 1 }, { unique: true }]]);

    // they are added once
    stubIndexes.resolves(false);
    collection.createIndex.resetHistory();
    await ResyncDatabase.collection(_ctx);
    await ResyncDatabase.schoolsCollection(_ctx);
    chai.expect(collection.createIndex.callCount).to.equal(0);

    // as before the test: no database
    DBMgr.connect.resolves({ collection: () => null });
    await ResyncDatabase.init(_ctx);
  }).timeout(10000);
});
