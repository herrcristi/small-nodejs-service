const chai = require('chai');

const NotificationsUtils = require('../../utils/base-service.notifications.utils.js');

describe('Notifications Utils getResyncSchema', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * the job of the work; nothing else (all the objects), or the service that has the changed objects, their ids (at least
   * one, 5000 at most) and the previous ones of the objects that got another id
   */
  it('should validate a resync', async () => {
    const ids = (count) => Array.from({ length: count }, (value, index) => `id${index}`);
    const cases = [
      { resyncInfo: { referenceServiceName: 'classes', referenceIDs: ['math'] }, error: null },
      { resyncInfo: { referenceServiceName: 'classes', referenceIDs: ids(5000), previousIDs: [] }, error: null },
      {
        resyncInfo: {
          referenceServiceName: 'students',
          referenceIDs: ['b'],
          previousIDs: [{ id: 'b', previousID: 'a' }],
        },
        error: null,
      },
      { resyncInfo: {}, error: null },
      {
        resyncInfo: { referenceIDs: ['math'] },
        error: '"value" contains [referenceIDs] without its required peers [referenceServiceName]',
      },
      {
        resyncInfo: { referenceServiceName: 'classes' },
        error: '"value" contains [referenceServiceName] without its required peers [referenceIDs]',
      },
      {
        resyncInfo: { referenceServiceName: 'classes', referenceIDs: [] },
        error: '"referenceIDs" must contain at least 1 items',
      },
      {
        resyncInfo: { referenceServiceName: 'classes', referenceIDs: ids(5001) },
        error: '"referenceIDs" must contain less than or equal to 5000 items',
      },
      {
        resyncInfo: { referenceServiceName: 'classes', referenceIDs: [{ $ne: 1 }] },
        error: '"referenceIDs[0]" must be a string',
      },
      {
        resyncInfo: { referenceServiceName: 'students', referenceIDs: ['b'], previousIDs: [{ id: 'b' }] },
        error: '"previousIDs[0].previousID" is required',
      },
      {
        resyncInfo: { referenceServiceName: 'classes', referenceIDs: ['math'], other: 1 },
        error: '"other" is not allowed',
      },
    ];
    const job = { id: 'J1', tenantID: 'school1' };
    for (const { resyncInfo, error } of cases) {
      const v = NotificationsUtils.getResyncSchema().validate({ job, ...resyncInfo });
      chai.expect(v.error?.message || null).to.equal(error);
    }

    // the job
    const jobCases = [
      { resyncInfo: {}, error: '"job" is required' },
      { resyncInfo: { job: { id: 'J1' } }, error: '"job.tenantID" is required' },
      { resyncInfo: { job: { id: { $ne: 1 }, tenantID: 'school1' } }, error: '"job.id" must be a string' },
    ];
    for (const { resyncInfo, error } of jobCases) {
      const v = NotificationsUtils.getResyncSchema().validate(resyncInfo);
      chai.expect(v.error?.message).to.equal(error);
    }
  }).timeout(10000);
});
