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
   * the pipeline of the change stream of a process with these services
   */
  const getPipeline = (serviceNames) => {
    DbChangeStreamUtils.follow.resetHistory();
    CacheDatabase.followChanges(serviceNames, {});
    return DbChangeStreamUtils.follow.firstCall.args[1];
  };

  /**
   * if the change stream asks the changes of a collection
   */
  const isFollowed = (pipeline, collectionName) => {
    return pipeline[0].$match.$or.some(({ 'ns.coll': condition }) => {
      return condition.$in?.includes(collectionName) || new RegExp(condition.$regex || '^$').test(collectionName);
    });
  };

  /**
   * the change stream asks only the collections of the services of the process whose objects are cached
   */
  it('should follow only the collections of the services of the process', async () => {
    sinon.stub(DbChangeStreamUtils, 'follow').returns({ close: async () => {} });

    // all the services: never the logins, the sessions, the events
    const all = getPipeline(['users', 'schools', 'students', 'groups', 'schedules']);
    for (const name of ['users', 'schools', 'students_school1', 'groups_school1', 'schedules_school-univ1']) {
      chai.expect(isFollowed(all, name), name).to.equal(true);
    }
    for (const name of ['users-auth', 'users-auth-sessions', 'users_x', 'events', 'events_school1', 'x_students_y']) {
      chai.expect(isFollowed(all, name), name).to.equal(false);
    }

    // one process of several: only its collections
    const classes = getPipeline(['classes', 'locations']);
    chai.expect(classes[0].$match.$or).to.have.length(1);
    chai.expect(isFollowed(classes, 'classes_school1')).to.equal(true);
    chai.expect(isFollowed(classes, 'locations_school1')).to.equal(true);
    chai.expect(isFollowed(classes, 'students_school1')).to.equal(false);
    chai.expect(isFollowed(classes, 'users')).to.equal(false);

    // only the objects of all the schools
    const users = getPipeline(['users']);
    chai.expect(users[0].$match.$or).to.deep.equal([{ 'ns.coll': { $in: ['users'] } }]);
  }).timeout(10000);

  /**
   * a change brings the id and the number of changes of its object, not the object; a new object is not asked (nobody
   * read it before)
   */
  it('should ask only the versions of the changed objects', async () => {
    const stubFollow = sinon.stub(DbChangeStreamUtils, 'follow').returns({ close: async () => {} });
    const handlers = {};

    // call
    CacheDatabase.followChanges(['students'], handlers);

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
