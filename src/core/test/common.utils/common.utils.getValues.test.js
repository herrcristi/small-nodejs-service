const chai = require('chai');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  const obj = {
    name: 'Math',
    count: 0,
    description: null,
    class: { id: 'class1' },
    groups: [
      { id: 'A', students: [{ id: 'jane' }, { id: 'john' }] },
      { id: 'B', students: [{ id: 'mary' }] },
      { id: 'C' },
      null,
    ],
  };

  /**
   * the values of a field: of the object, of an object inside it, of the items of its lists (also inside other lists)
   */
  it('should getValues', async () => {
    for (const [field, values] of [
      ['name', ['Math']],
      ['count', [0]],
      ['class.id', ['class1']],
      ['groups.id', ['A', 'B', 'C']],
      ['groups.students.id', ['jane', 'john', 'mary']],
      ['groups.students', [{ id: 'jane' }, { id: 'john' }, { id: 'mary' }]],
    ]) {
      const res = CommonUtils.getValues(obj, field);
      chai.expect(res, field).to.deep.equal(values);
    }
  }).timeout(10000);

  /**
   * a field that the object does not have (or is null) has no values
   */
  it('should getValues empty', async () => {
    for (const field of ['professors', 'professors.id', 'name.id', 'description', 'description.id', 'groups.name']) {
      const res = CommonUtils.getValues(obj, field);
      chai.expect(res, field).to.deep.equal([]);
    }
    for (const empty of [undefined, null]) {
      chai.expect(CommonUtils.getValues(empty, 'name')).to.deep.equal([]);
    }
  }).timeout(10000);
});
