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
   * the ids of the references of some objects, for each kind of field, each id once
   */
  it('should get the ids of the references', async () => {
    // a list
    const students = [
      { id: 'jane', groups: [{ id: 'A' }, { id: 'B' }] },
      { id: 'john', groups: [{ id: 'A' }] },
      { id: 'mary', groups: [] },
      { id: 'emily' },
    ];
    chai.expect(ReferencesUtils.getReferencesIDs(students, 'groups[]')).to.deep.equal(['A', 'B']);

    // one object
    const schedules = [
      { class: { id: 'math' }, schedules: [{ location: { id: 'L1' } }, { location: { id: 'L2' } }] },
      { class: { id: 'math' }, schedules: [{ location: { id: 'L1' } }, {}] },
    ];
    chai.expect(ReferencesUtils.getReferencesIDs(schedules, 'class')).to.deep.equal(['math']);

    // a field inside the objects of a list
    chai.expect(ReferencesUtils.getReferencesIDs(schedules, 'schedules[].location')).to.deep.equal(['L1', 'L2']);

    // no objects
    chai.expect(ReferencesUtils.getReferencesIDs([], 'groups[]')).to.deep.equal([]);
  }).timeout(10000);
});
