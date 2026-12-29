const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * every object of a filter, some at a time
 */
describe('DB-Ops Utils enumAll', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const filter = { filter: { status: 'active' }, projection: { _id: 0, id: 1 } };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  /**
   * a collection with the objects id01, id02, ... that match the filter; an answer of the database has answerSize objects at
   * most (16 MB), and the objects of deletedIDs are deleted after their ids were read
   */
  const getConfig = (count, { answerSize = Infinity, deletedIDs = [] } = {}) => {
    const objs = Array.from({ length: count }, (value, index) => ({ id: `id${`${index + 1}`.padStart(2, '0')}` }));
    const find = sinon.stub().callsFake((findFilter, options) => {
      const ids = findFilter.id?.$in;
      const lastID = findFilter.$and?.[1].id.$gt || '';
      let limit = Infinity;
      const cursor = {
        project: () => cursor,
        sort: () => cursor,
        limit: (value) => {
          limit = value;
          return cursor;
        },
        toArray: async () => {
          const found = ids
            ? objs.filter(({ id }) => ids.includes(id) && !deletedIDs.includes(id)).slice(0, answerSize)
            : objs.filter(({ id }) => id > lastID);
          return found.slice(0, limit);
        },
      };
      return cursor;
    });
    return { serviceName: 'service', maxTimeMS: 30000, collection: { find } };
  };

  /**
   * all the answers until the empty one, or a failure
   */
  const enumAll = async (config, options) => {
    const answers = [];
    const iterator = {};
    for (;;) {
      const r = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, options);
      answers.push(r);
      if (r.error || !r.value.length) {
        return answers;
      }
    }
  };
  const getIDs = (answers) => answers.map((r) => r.value.map(({ id }) => id));

  before(async function () {});

  beforeEach(async function () {
    // small sizes: 2 objects at a time, 6 ids are read at once
    sinon.stub(DbOpsUtils.Constants, 'ChunkSize').value(2);
    sinon.stub(DbOpsUtils.Constants, 'MaxIDs').value(6);
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * every object once, in the order of the id, then an empty answer
   */
  it('should give all the objects', async () => {
    const cases = [
      { count: 0, sizes: [0] },
      { count: 3, sizes: [2, 1, 0] },
      { count: 6, sizes: [2, 2, 2, 0] }, // exactly MaxIDs
      { count: 9, sizes: [2, 2, 2, 2, 1, 0] }, // the ids are read two times
    ];
    for (const { count, sizes } of cases) {
      const answers = await enumAll(getConfig(count), readPrimary);
      const expected = Array.from({ length: count }, (value, index) => `id0${index + 1}`);
      chai.expect(getIDs(answers).flat(), `${count}`).to.deep.equal(expected);
      chai.expect(answers.map((r) => r.value.length)).to.deep.equal(sizes);
    }
  }).timeout(10000);

  /**
   * the ids first, then the objects of these ids; each read has the options and its time limit
   */
  it('should read with the options', async () => {
    const options = { readPreference: 'primary', maxTimeMS: 30000 };
    const objsOptions = { ...options, batchSize: 2, singleBatch: true };
    const config = getConfig(2);
    await enumAll(config, readPrimary);
    chai.expect(config.collection.find.args).to.deep.equal([
      [{ status: 'active' }, options],
      [{ id: { $in: ['id01', 'id02'] } }, objsOptions],
      [{ $and: [{ status: 'active' }, { id: { $gt: 'id02' } }] }, options], // there are no others
    ]);

    // another size
    const answers = await enumAll(getConfig(5), { ...readPrimary, chunkSize: 4 });
    chai.expect(answers.map((r) => r.value.length)).to.deep.equal([4, 1, 0]);
  }).timeout(10000);

  /**
   * large objects: an answer of the database (16 MB) has only some of them, the ids of the other ones stay in the iterator
   */
  it('should give large objects fewer at a time', async () => {
    const answers = await enumAll(getConfig(5, { answerSize: 1 }), { chunkSize: 3 });
    chai.expect(getIDs(answers)).to.deep.equal([['id01'], ['id02'], ['id03'], ['id04'], ['id05'], []]);
  }).timeout(10000);

  /**
   * objects deleted after their ids were read are skipped; an answer is empty only at the end
   */
  it('should skip the deleted objects', async () => {
    const answers = await enumAll(getConfig(7, { deletedIDs: ['id01', 'id02', 'id03', 'id07'] }));
    chai.expect(getIDs(answers).flat()).to.deep.equal(['id04', 'id05', 'id06']);
    chai.expect(answers.filter((r) => !r.value.length)).to.have.length(1);
  }).timeout(10000);

  /**
   * a failure is returned, never thrown (a call that ran too long: 503, as the other reads); with the same iterator the
   * caller can try again, nothing is lost
   */
  it('should return the failure of a read', async () => {
    const config = getConfig(5);
    config.collection.find.onCall(2).throws(Object.assign(new Error('time limit'), { code: 50 }));

    const iterator = {};
    const answers = [];
    for (let call = 1; call <= 5; call++) {
      answers.push(await DbOpsUtils.enumAll(config, filter, iterator, _ctx));
    }
    chai.expect(answers.map((r) => r.status)).to.deep.equal([200, 503, 200, 200, 200]);
    const given = answers.filter((r) => !r.error);
    chai.expect(getIDs(given)).to.deep.equal([['id01', 'id02'], ['id03', 'id04'], ['id05'], []]);

    const failed = getConfig(1);
    failed.collection.find.throws(new Error('Test error'));
    const [r] = await enumAll(failed);
    chai.expect([r.status, r.error.message]).to.deep.equal([500, 'Test error']);
  }).timeout(10000);

  /**
   * the iterator knows how to continue: the ids that are left, the last id, how many were given, and when it started
   */
  it('should continue with the iterator', async () => {
    const config = getConfig(5);
    const { find } = config.collection;
    const iterator = {};
    await DbOpsUtils.enumAll(config, filter, iterator, _ctx);
    const { time } = iterator;
    chai.expect(time).to.be.a('number');
    chai.expect(iterator).to.deep.equal({ ids: ['id03', 'id04', 'id05'], lastID: 'id05', count: 2, time });
    chai.expect(find.callCount).to.equal(2); // the ids, then the objects

    // the ids are not read again
    await DbOpsUtils.enumAll(config, filter, iterator, _ctx);
    chai.expect(iterator).to.deep.equal({ ids: ['id05'], lastID: 'id05', count: 4, time });
    chai.expect(find.callCount).to.equal(3);
  }).timeout(10000);
});
