const chai = require('chai');
const sinon = require('sinon');

const DbChangeStreamUtils = require('../../../core/utils/db-change-stream.utils.js');

const CacheDatabase = require('../../../services/cache/cache.database.js');

describe('Cache Database', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the change stream asks only the collections whose objects are cached in the process
   */
  it('should follow only the collections of the process', async () => {
    const stubFollow = sinon.stub(DbChangeStreamUtils, 'follow').returns({ close: async () => {} });

    // call
    CacheDatabase.followChanges(['users-auth-sessions', 'users'], {});
    CacheDatabase.followChanges(['users'], {});

    // check
    const collections = stubFollow.args.map(([, pipeline]) => pipeline[0].$match['ns.coll']);
    chai.expect(collections).to.deep.equal([{ $in: ['users-auth-sessions', 'users'] }, { $in: ['users'] }]);
  }).timeout(10000);

  /**
   * a change brings the id and the number of changes of its object, not the object; a new object is not asked (nobody
   * read it before)
   */
  it('should ask only the versions of the changed objects', async () => {
    const stubFollow = sinon.stub(DbChangeStreamUtils, 'follow').returns({ close: async () => {} });
    const handlers = {};

    // call
    CacheDatabase.followChanges(['users'], handlers);

    // check
    const [, pipeline, usedHandlers, options] = stubFollow.firstCall.args;
    chai.expect(usedHandlers).to.equal(handlers);
    chai.expect(options).to.deep.equal({ maxTimeMS: 30000 });
    chai.expect(pipeline[0].$match.operationType).to.deep.equal({ $in: ['update', 'replace', 'delete', 'drop'] });
    chai.expect(pipeline[1].$project).to.deep.equal({
      operationType: 1,
      ns: 1,
      documentKey: 1,
      'updateDescription.updatedFields.modifiedCount': 1,
    });
  }).timeout(10000);
});
