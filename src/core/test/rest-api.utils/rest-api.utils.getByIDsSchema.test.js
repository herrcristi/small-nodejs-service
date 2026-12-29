const chai = require('chai');

const RestApiUtils = require('../../utils/rest-api.utils.js');

describe('Rest API Utils getByIDsSchema', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * the ids of the objects (5000 at most) and the fields to answer
   */
  it('should validate the read of some objects by their ids', async () => {
    const ids = (count) => Array.from({ length: count }, (value, index) => `id${index}`);
    const cases = [
      { body: { ids: ['math'], projection: { _id: 0, id: 1, 'students.id': 1 } }, error: null },
      { body: { ids: ids(5000), projection: {} }, error: null },
      { body: { ids: ids(5001), projection: {} }, error: '"ids" must contain less than or equal to 5000 items' },
      { body: { projection: {} }, error: '"ids" is required' },
      { body: { ids: [{ $ne: 1 }], projection: {} }, error: '"ids[0]" must be a string' },
      { body: { ids: ['math'], projection: {}, other: 1 }, error: '"other" is not allowed' },
    ];
    for (const { body, error } of cases) {
      const v = RestApiUtils.getByIDsSchema().validate(body);
      chai.expect(v.error?.message || null).to.equal(error);
    }
    const expression = { ids: ['math'], projection: { name: { $function: 'x' } } };
    chai.expect(RestApiUtils.getByIDsSchema().validate(expression).error).to.be.an('error');
  }).timeout(10000);
});
