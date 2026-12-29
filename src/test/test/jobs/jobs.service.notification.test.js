const sinon = require('sinon');
const chai = require('chai');

const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const JobsReferencesService = require('../../../services/jobs/jobs.references.service.js');

describe('Jobs Service notification', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the jobs reference no object of other services: a notification of another service changes nothing (a school that is
   * deleted: schools.delete.cleanup.test.js)
   */
  it('should ignore the notifications of the other services', async () => {
    // stub: no change is expected
    const stubDrop = sinon.stub(JobsDatabase, 'drop');

    // call
    const res = await JobsReferencesService.notification(
      { serviceName: 'students', removed: [{ id: 'student1' }] },
      _ctx
    );

    // check
    chai.expect(res).to.deep.equal({ status: 200, value: false });
    chai.expect(stubDrop.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * notification fail validation
   */
  it('should notification fail validation', async () => {
    // call: no service name
    const res = await JobsReferencesService.notification({ removed: [{ id: 'school1' }] }, _ctx);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Failed to validate schema. Error: "serviceName" is required');
  }).timeout(10000);
});
