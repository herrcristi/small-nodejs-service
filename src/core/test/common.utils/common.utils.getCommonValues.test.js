const chai = require('chai');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  /**
   * the values that are in all the lists, each one once; the lists are not changed
   */
  it('should getCommonValues', async () => {
    for (const [lists, values] of [
      [
        [
          ['a', 'b', 'c'],
          ['b', 'c', 'd'],
          ['c', 'd'],
        ],
        ['c'],
      ],
      [
        [
          ['a', 'b'],
          ['b', 'a'],
        ],
        ['a', 'b'],
      ],
      [[['a', 'b'], ['b']], ['b']],
      [[['a'], ['b'], ['a']], []],
      [[['a'], []], []],
      [[[], ['a']], []],
      [
        [
          ['a', 'a'],
          ['a', 'a'],
        ],
        ['a'],
      ],
      [[['a', 'b', 'a']], ['a', 'b']],
      [[], []],
    ]) {
      const expectedLists = structuredClone(lists);
      const res = CommonUtils.getCommonValues(lists);
      chai.expect(res, JSON.stringify(lists)).to.have.members(values);
      chai.expect(res.length, JSON.stringify(lists)).to.equal(values.length);
      chai.expect(lists).to.deep.equal(expectedLists);
    }
  }).timeout(10000);
});
