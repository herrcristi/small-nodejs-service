const chai = require('chai');
const sinon = require('sinon');

const ReferencesUtils = require('../../utils/base-service.references.utils.js');

describe('Base Service References Utils', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the referenced objects keep their order, and a chunk has 1000 targets at most (an object alone can have more)
   */
  it('should split the referenced objects by the count of their targets', async () => {
    // example: [600, 400, 30] are the groups 0, 1 and 2, with 600, 400 and 30 students
    const cases = [
      { counts: [], chunks: [] },
      { counts: [0, 0, 0], chunks: [[0, 1, 2]] },
      { counts: [600, 400, 30], chunks: [[0, 1], [2]] },
      { counts: [600, 401, 30], chunks: [[0], [1, 2]] },
      { counts: [30, 5000, 0, 30], chunks: [[0], [1], [2, 3]] },
    ];
    for (const { counts, chunks } of cases) {
      const groups = counts.map((count, id) => ({ objInfo: { id }, targetsIDs: Array(count).fill('student') }));
      const res = ReferencesUtils.getChunksByTargets(groups, 1000);
      const ids = res.map((chunk) => chunk.map(({ objInfo }) => objInfo.id));
      chai.expect(ids, counts.join()).to.deep.equal(chunks);
      chai.expect(res.flat(), counts.join()).to.deep.equal(groups);
    }
  }).timeout(10000);
});
