const chai = require('chai');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils isSame', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * two values are compared with everything in them, in any order of the fields
   */
  it('should compare two values', async () => {
    const obj = { id: 'A', students: [{ id: 'jane' }, { id: 'john' }] };
    chai.expect(CommonUtils.isSame(obj, { students: [{ id: 'jane' }, { id: 'john' }], id: 'A' })).to.equal(true);
    chai.expect(CommonUtils.isSame(obj, { id: 'A', students: [{ id: 'john' }, { id: 'jane' }] })).to.equal(false);
    chai.expect(CommonUtils.isSame(obj, { ...obj, name: undefined })).to.equal(false);
    chai.expect(CommonUtils.isSame([], [])).to.equal(true);
    chai.expect(CommonUtils.isSame(1, '1')).to.equal(false);
    chai.expect(CommonUtils.isSame(null, undefined)).to.equal(false);
  }).timeout(10000);

  /**
   * the ignored fields may be different, or missing, at any depth; the values are not changed
   */
  it('should ignore some fields', async () => {
    const options = { ignoredFields: ['modifiedCount'] };
    const obj = { id: 'A', modifiedCount: 4, students: [{ id: 'jane', modifiedCount: 1 }] };
    const other = { id: 'A', students: [{ id: 'jane', modifiedCount: 2 }] };
    chai.expect(CommonUtils.isSame(obj, other)).to.equal(false);
    chai.expect(CommonUtils.isSame(obj, other, options)).to.equal(true);
    chai.expect(CommonUtils.isSame(obj, { ...other, students: [{ id: 'john' }] }, options)).to.equal(false);
    chai.expect(obj).to.deep.equal({ id: 'A', modifiedCount: 4, students: [{ id: 'jane', modifiedCount: 1 }] });

    // the dates, null and a missing object
    const day = (value) => ({ at: new Date(value), end: null });
    chai.expect(CommonUtils.isSame(day('2026-01-01'), day('2026-01-01'), options)).to.equal(true);
    chai.expect(CommonUtils.isSame(day('2026-01-01'), day('2026-01-02'), options)).to.equal(false);
    chai.expect(CommonUtils.isSame(undefined, obj, options)).to.equal(false);

    // another kind of value, another length, another field
    chai.expect(CommonUtils.isSame([], {}, options)).to.equal(false);
    chai.expect(CommonUtils.isSame([1], [1, 2], options)).to.equal(false);
    chai.expect(CommonUtils.isSame({ id: 'A' }, { id: 'A', name: 'A' }, options)).to.equal(false);
    chai.expect(CommonUtils.isSame({ id: 'A', name: undefined }, { id: 'A', type: 'A' }, options)).to.equal(false);
  }).timeout(10000);
});
