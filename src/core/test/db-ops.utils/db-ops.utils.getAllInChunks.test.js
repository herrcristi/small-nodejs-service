const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * every object of a filter, some at a time
 */
describe('DB-Ops Utils getAllInChunks', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const filter = { filter: { status: 'active' }, projection: { _id: 0, id: 1 } };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };

  /**
   * a collection with the objects id01, id02, ... that match the filter, and the other ones; an answer of the database has
   * answerSize objects at most (16 MB)
   */
  const getConfig = (count, answerSize = Infinity, otherObjs = []) => {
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
            ? [...objs, ...otherObjs].filter(({ id }) => ids.includes(id)).slice(0, answerSize)
            : objs.filter(({ id }) => id > lastID);
          return found.slice(0, limit);
        },
      };
      return cursor;
    });
    const countDocuments = sinon.stub().resolves(count);
    return { serviceName: 'service', maxTimeMS: 30000, collection: { find, countDocuments } };
  };

  const readAll = async (config, options) => {
    const chunks = [];
    for await (const r of DbOpsUtils.getAllInChunks(config, filter, _ctx, options)) {
      chunks.push(r);
    }
    return chunks;
  };
  const getIDs = (chunks) => chunks.map((r) => r.value.map(({ id }) => id));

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
   * every object once, with the progress; not many: all the ids at once, with the index of the filter
   */
  it('should get all the objects', async () => {
    const cases = [
      { count: 0, percentages: [] },
      { count: 3, percentages: [67, 100] },
      { count: 6, percentages: [33, 67, 100] }, // exactly MaxIDs
      { count: 9, percentages: [22, 44, 67, 89, 100] }, // more: in the order of the id
    ];
    for (const { count, percentages } of cases) {
      const config = getConfig(count);
      const chunks = await readAll(config, readPrimary);
      const expected = Array.from({ length: count }, (value, index) => `id0${index + 1}`);
      chai.expect(getIDs(chunks).flat(), `${count}`).to.deep.equal(expected);
      chai.expect(chunks.map((r) => Math.round(r.percentage))).to.deep.equal(percentages);
      chai.expect(config.collection.countDocuments.callCount).to.equal(count > 6 ? 1 : 0);
    }
  }).timeout(10000);

  /**
   * the ids first, then the objects; each read has the options and its time limit, and asks for the index of the id when it
   * goes in its order
   */
  it('should read with the options', async () => {
    const options = { readPreference: 'primary', maxTimeMS: 30000 };
    const objsOptions = { ...options, batchSize: 2, singleBatch: true };
    const { collection } = getConfig(2);
    await readAll({ serviceName: 'service', maxTimeMS: 30000, collection }, readPrimary);
    chai.expect(collection.find.args).to.deep.equal([
      [{ status: 'active' }, options],
      [{ id: { $in: ['id01', 'id02'] } }, objsOptions],
    ]);

    const many = getConfig(7).collection;
    await readAll({ serviceName: 'service', maxTimeMS: 30000, collection: many }, readPrimary);
    const byID = { ...options, hint: { id: 1 } };
    const next = { $and: [{ status: 'active' }, { id: { $gt: 'id02' } }] };
    chai.expect(many.find.args[1]).to.deep.equal([{ status: 'active' }, byID]);
    chai.expect(many.find.args[3]).to.deep.equal([next, byID]);

    // another size
    const chunks = await readAll(getConfig(5), { ...readPrimary, chunkSize: 4 });
    chai.expect(getIDs(chunks).map((ids) => ids.length)).to.deep.equal([4, 1]);
  }).timeout(10000);

  /**
   * large objects: an answer of the database (16 MB) has only some of them, the other ones are read after it
   */
  it('should read large objects fewer at a time', async () => {
    const chunks = await readAll(getConfig(5, 1), { chunkSize: 3 });
    chai.expect(getIDs(chunks)).to.deep.equal([['id01'], ['id02'], ['id03'], ['id04'], ['id05']]);
  }).timeout(10000);

  /**
   * also the objects of some known ids, each one once; one that does not exist is skipped
   */
  it('should read the other ids too', async () => {
    const others = [{ id: 'other1' }, { id: 'other2' }, { id: 'other3' }];
    const alsoIDs = ['id02', 'other1', 'deleted', 'other2', 'other3'];
    const chunks = await readAll(getConfig(3, Infinity, others), { ...readPrimary, alsoIDs });
    chai.expect(getIDs(chunks)).to.deep.equal([['id01', 'id02'], ['id03'], ['other1'], ['other2', 'other3']]);
    chai.expect(chunks.at(-1).percentage).to.equal(100);
  }).timeout(10000);

  /**
   * a failure is the last answer (a call that ran too long: 503, as the other reads); it is never thrown
   */
  it('should return the failure of a read', async () => {
    const config = getConfig(5);
    config.collection.find.onCall(2).throws(Object.assign(new Error('time limit'), { code: 50 }));
    chai.expect((await readAll(config)).map((r) => r.status)).to.deep.equal([200, 503]);

    const failed = getConfig(1);
    failed.collection.find.throws(new Error('Test error'));
    const [r] = await readAll(failed);
    chai.expect([r.status, r.error.message]).to.deep.equal([500, 'Test error']);
  }).timeout(10000);

  /**
   * the caller stops after a chunk: nothing more is read
   */
  it('should stop with its caller', async () => {
    const config = getConfig(5);
    for await (const r of DbOpsUtils.getAllInChunks(config, filter, _ctx)) {
      chai.expect(r.value).to.have.length(2);
      break;
    }
    chai.expect(config.collection.find.callCount).to.equal(2);
  }).timeout(10000);
});
