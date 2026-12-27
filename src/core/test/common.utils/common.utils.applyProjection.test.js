const chai = require('chai');
const sinon = require('sinon');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils Apply Projection', function () {
  const getSchedule = () => ({
    _id: 'database1',
    id: 'schedule1',
    name: 'Math 1A',
    class: { id: 'class1', name: 'Math' },
    groups: [{ id: 'group1', name: 'A' }, { id: 'group2' }],
  });

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the fields to keep: only them, as getProjectedObj
   */
  it('should give the fields of a projection', async () => {
    const res = CommonUtils.applyProjection(getSchedule(), { _id: 0, id: 1, 'groups.id': 1 });
    chai.expect(res).to.deep.equal({ id: 'schedule1', groups: [{ id: 'group1' }, { id: 'group2' }] });
  }).timeout(10000);

  /**
   * no field to keep: the whole object, without the fields left out (also inside objects and lists)
   */
  it('should give the whole object without the fields left out', async () => {
    // no projection, or an empty one
    for (const projection of [undefined, null, {}]) {
      chai.expect(CommonUtils.applyProjection(getSchedule(), projection)).to.deep.equal(getSchedule());
    }

    // the fields left out; a field that it does not have changes nothing
    const projection = { _id: 0, 'class.name': 0, 'groups.name': 0, 'name.first': 0, missing: 0, 'missing.id': 0 };
    chai.expect(CommonUtils.applyProjection(getSchedule(), projection)).to.deep.equal({
      id: 'schedule1',
      name: 'Math 1A',
      class: { id: 'class1' },
      groups: [{ id: 'group1' }, { id: 'group2' }],
    });
  }).timeout(10000);
});
