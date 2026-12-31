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
   * stringify filter
   */
  it('should stringify filter', async () => {
    // call
    let res = JSON.stringify(
      {
        id: 'id1',
        search: /name/i,
      },
      CommonUtils.stringifyFilter
    );
    console.log(`\nTest returned: ${res}\n`);

    // check
    chai.expect(res).to.equal('{"id":"id1","search":"/name/i"}');
  }).timeout(10000);

  /**
   * stringify only the ids of the first items of a long list (a log does not grow with the objects of a school)
   */
  it('should stringify the first ids of a long list', async () => {
    const ids = Array.from({ length: 21 }, (value, index) => `id${index}`);
    const short = ids.slice(0, 20);
    const long = [...short, '... and 1 more'];

    // at any depth, also in a filter
    const objs = { short, more: { ids } };
    chai
      .expect(JSON.stringify(objs, CommonUtils.stringifyList))
      .to.equal(JSON.stringify({ short, more: { ids: long } }));
    const filter = { search: /name/i, id: { $in: ids } };
    chai
      .expect(JSON.stringify(filter, CommonUtils.stringifyFilter))
      .to.equal(JSON.stringify({ search: '/name/i', id: { $in: long } }));

    // a long list of objects: only their ids; a short one: the objects; an item without an id stays as it is
    const students = ids.map((id) => ({ id, user: { email: `${id}@testdomain.test` } }));
    const names = ids.map((name) => ({ name }));
    const group = { id: 'chess', students, schedules: [{ id: 'algebra', name: 'Algebra' }], names };
    chai.expect(JSON.parse(JSON.stringify(group, CommonUtils.stringifyList))).to.deep.equal({
      ...group,
      students: long,
      names: [...names.slice(0, 20), '... and 1 more'],
    });

    // the list itself is not changed
    chai.expect(ids).to.have.length(21);
    chai.expect(students[0]).to.have.property('user');
  }).timeout(10000);
});
