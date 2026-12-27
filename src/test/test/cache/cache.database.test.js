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
   * the change stream asks only the collections whose objects are cached: never the logins, the sessions, the events
   */
  it('should follow only the collections of the cached objects', async () => {
    const stubFollow = sinon.stub(DbChangeStreamUtils, 'follow').returns({ close: async () => {} });
    const handlers = {};

    // call
    CacheDatabase.followChanges(handlers);

    // check
    const [, pipeline, usedHandlers, options] = stubFollow.firstCall.args;
    chai.expect(usedHandlers).to.equal(handlers);
    chai.expect(options).to.deep.equal({ maxTimeMS: 30000 });
    const [names, pattern] = pipeline[0].$match.$or.map((condition) => condition['ns.coll']);
    const isFollowed = (name) => names.$in.includes(name) || new RegExp(pattern.$regex).test(name);
    for (const name of ['users', 'schools', 'students_school1', 'groups_school1', 'schedules_school-univ1']) {
      chai.expect(isFollowed(name), name).to.equal(true);
    }
    for (const name of ['users-auth', 'users-auth-sessions', 'users_x', 'events', 'events_school1', 'x_students_y']) {
      chai.expect(isFollowed(name), name).to.equal(false);
    }
  }).timeout(10000);
});
