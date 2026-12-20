const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * project obj
   */
  it('should project obj', async () => {
    let obj = {
      name: 'user',
      type: 'type',
      password: 'pass',
    };

    let projection = { name: 1, type: 0, status: 1 };

    // call
    let res = CommonUtils.getProjectedObj(obj, projection);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({ name: 'user' });

    // empty projection
    projection = {};

    res = CommonUtils.getProjectedObj(obj, projection);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    chai.expect(res).to.deep.equal({});
  }).timeout(10000);

  /**
   * a field inside an object or inside each object of a list (a name with dots), as MongoDB projects it
   */
  it('should project the fields inside objects and lists', async () => {
    const obj = {
      id: 'schedule1',
      user: { id: 'user1', email: 'jane.smith@testdomain.test', status: 'active' },
      groups: [{ id: 'group1', name: 'A', students: [] }, 'not an object', { id: 'group2', name: 'B' }],
      class: { id: 'class1', name: 'Math' },
      status: 'active',
    };

    // call: a field of an object, two fields of the objects of a list
    const res = CommonUtils.getProjectedObj(obj, { id: 1, 'user.id': 1, 'groups.id': 1, 'groups.name': 1 });

    // check: only those fields; a list keeps only its objects
    chai.expect(res).to.deep.equal({
      id: 'schedule1',
      user: { id: 'user1' },
      groups: [
        { id: 'group1', name: 'A' },
        { id: 'group2', name: 'B' },
      ],
    });

    // case: a field that is missing inside an object, inside a value that is not an object, deeper, or not projected
    const resMissing = CommonUtils.getProjectedObj(obj, {
      'user.name': 1,
      'status.value': 1,
      'class.teacher.name': 1,
      'class.id': 0,
      'missing.id': 1,
    });
    chai.expect(resMissing).to.deep.equal({ user: {}, class: {} });

    // case: the whole object and a field inside it, in both orders: the whole object, the original not changed
    const original = JSON.parse(JSON.stringify(obj));
    chai.expect(CommonUtils.getProjectedObj(obj, { groups: 1, 'groups.id': 1 })).to.deep.equal({ groups: obj.groups });
    chai.expect(CommonUtils.getProjectedObj(obj, { 'user.id': 1, user: 1 })).to.deep.equal({ user: obj.user });
    chai.expect(obj).to.deep.equal(original);
  }).timeout(10000);

  /**
   * null obj
   */
  it('should project nu ', async () => {
    let projection = { name: 1, type: 0, status: 1 };

    // undefined
    let obj = undefined;

    // call
    let res = CommonUtils.getProjectedObj(obj, projection);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(undefined);

    // null
    obj = null;

    res = CommonUtils.getProjectedObj(obj, projection);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    chai.expect(res).to.equal(null);
  }).timeout(10000);
});
