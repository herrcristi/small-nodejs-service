const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

/**
 * the logs of the database calls do not grow with the objects: a long list is logged with ids and a count
 */
describe('DB-Ops Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const projection = { _id: 0 };

  // a group with 1000 students, 70 KB
  const students = Array.from({ length: 1000 }, (_, i) => ({
    id: `student${i}`,
    user: { name: `Student ${i}`, email: `student${i}@testdomain.test` },
  }));
  const getGroup = () => ({ id: 'chess', name: 'Chess', status: 'active', students });

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * every call that reads or writes one object, with its failure: 20 ids and how many more, nothing else of the students
   */
  it('should log only ids and counts of a large object', async () => {
    const found = { lastErrorObject: { n: 1 }, value: getGroup() };
    const patchInfo = { set: { name: 'Chess club' }, add: { students } };
    const calls = [
      { name: 'getOne', call: (config) => DbOpsUtils.getOne(config, 'chess', projection, _ctx) },
      { name: 'post', call: (config) => DbOpsUtils.post(config, getGroup(), _ctx) },
      { name: 'postAll', call: (config) => DbOpsUtils.postAll(config, [...students], _ctx) },
      { name: 'put', call: (config) => DbOpsUtils.put(config, 'chess', getGroup(), projection, _ctx) },
      { name: 'patch', call: (config) => DbOpsUtils.patch(config, 'chess', patchInfo, projection, _ctx) },
      { name: 'delete', call: (config) => DbOpsUtils.delete(config, 'chess', projection, _ctx) },
    ];
    const collection = {
      findOne: async () => getGroup(),
      insertOne: async () => ({ acknowledged: true, insertedId: 'chess' }),
      insertMany: async () => ({ insertedCount: students.length }),
      findOneAndUpdate: async () => found,
      findOneAndDelete: async () => found,
      bulkWrite: async () => ({ matchedCount: 1 }),
    };
    const failure = async () => {
      throw new Error('Failed');
    };
    const failed = Object.fromEntries(Object.keys(collection).map((name) => [name, failure]));

    for (const { name, call } of calls) {
      for (const [result, resultCollection] of Object.entries({ collection, failed })) {
        // call
        const stubLog = sinon.stub(console, 'log');
        const res = await call({ serviceName: 'groups', maxTimeMS: 30000, collection: resultCollection });
        const logs = stubLog.args.map(([text]) => text);
        stubLog.restore();

        // check
        chai.expect(res.status, name).to.be.oneOf(result === 'failed' ? [500] : [200, 201]);
        chai.expect(logs.length, name).to.be.at.least(1);
        const hasStudents = result !== 'failed' || ['post', 'postAll', 'patch'].includes(name);
        chai
          .expect(
            logs.some((text) => text.includes('... and 980 more')),
            `${name} ${result}`
          )
          .to.equal(hasStudents);
        for (const text of logs) {
          chai.expect(text.length, `${name} ${result}`).to.be.below(3000);
          chai.expect(text, `${name} ${result}`).to.not.include('@testdomain.test');
        }
      }
    }
  }).timeout(10000);
});
