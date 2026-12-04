const chai = require('chai');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  /**
   * a field is removed from the object, also inside other objects; the other fields are not changed
   */
  it('should removeField', async () => {
    const getObj = () => ({ id: 'john', user: { name: 'John', address: { city: 'A', street: 'B' } } });
    for (const [field, expected] of [
      ['id', { user: { name: 'John', address: { city: 'A', street: 'B' } } }],
      ['user', { id: 'john' }],
      ['user.name', { id: 'john', user: { address: { city: 'A', street: 'B' } } }],
      ['user.address.city', { id: 'john', user: { name: 'John', address: { street: 'B' } } }],
    ]) {
      const obj = getObj();
      CommonUtils.removeField(obj, field);
      chai.expect(obj, field).to.deep.equal(expected);
    }
  }).timeout(10000);

  /**
   * an object that does not have the field (or what has it) is not changed
   */
  it('should removeField missing', async () => {
    for (const obj of [{}, { id: 'john' }, { user: null }, { user: { name: 'John' } }, { user: { address: null } }]) {
      const expected = structuredClone(obj);
      CommonUtils.removeField(obj, 'email');
      CommonUtils.removeField(obj, 'user.email');
      CommonUtils.removeField(obj, 'user.address.city');
      chai.expect(obj).to.deep.equal(expected);
    }
    CommonUtils.removeField(null, 'email');
    CommonUtils.removeField(undefined, 'user.email');
  }).timeout(10000);

  /**
   * the prototype of the object is never changed (its methods are not fields of the object)
   */
  it('should removeField never change the prototype', async () => {
    const obj = { id: 'john' };
    for (const field of ['__proto__.toString', 'constructor.prototype.toString']) {
      CommonUtils.removeField(obj, field);
      chai.expect(typeof Object.prototype.toString, field).to.equal('function');
    }
  }).timeout(10000);
});
