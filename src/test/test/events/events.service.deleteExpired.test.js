const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const ConfigSettings = require('../../../services/config.settings.js');
const EventsService = require('../../../services/events/events.service.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const EventsConstants = require('../../../services/events/events.constants.js');

describe('Events Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Events' };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the events older than their expiry are removed in the global log and in the log of each school; a failure is
   * logged, the next logs are still done and the first failure is returned at the end
   */
  it('should remove the expired events', async () => {
    // stub: two schools (only their ids), the events removed in the global log and in each school
    const stubSchools = sinon
      .stub(SchoolsRest, 'getAll')
      .resolves({ status: 200, value: [{ id: 'school1' }, { id: 'school2' }] });
    const stubDelete = sinon.stub(DbOpsUtils, 'deleteAll');
    stubDelete.onFirstCall().resolves({ status: 200, value: 3 });
    stubDelete.onSecondCall().resolves({ status: 200, value: 0 });
    stubDelete.onThirdCall().resolves({ status: 200, value: 2 });

    // call
    const before = Date.now();
    const res = await EventsService.deleteExpired(_ctx);

    // check: the ids of the schools, then removed in each log, only the events created before the expiry
    chai.expect(stubSchools.firstCall.args[0]).to.equal('projection=id');
    chai.expect(res).to.deep.equal({ status: 200, value: 5 });
    chai.expect(stubDelete.args.map((args) => args[2].tenantID)).to.deep.equal([undefined, 'school1', 'school2']);
    chai.expect(stubDelete.args.map((args) => args[0].serviceName)).to.deep.equal(['events', 'events', 'events']);
    const filter = stubDelete.firstCall.args[1].filter;
    chai.expect(Object.keys(filter)).to.deep.equal(['createdTimestamp']);
    const expiredBefore = new Date(filter.createdTimestamp.$lt).getTime();
    const expiresIn = ConfigSettings.getEventsExpiresIn() * 1000;
    chai.expect(expiredBefore).to.be.at.most(before - expiresIn + 60 * 1000);
    chai.expect(expiredBefore).to.be.at.least(before - expiresIn - 60 * 1000);

    // case: the second log fails: the third is still done, the failure is returned
    stubDelete.resetHistory();
    stubDelete.onSecondCall().resolves(fail);
    chai.expect(await EventsService.deleteExpired(_ctx)).to.deep.equal(fail);
    chai.expect(stubDelete.callCount).to.equal(3);

    // case: the schools can not be read: nothing removed
    stubDelete.resetHistory();
    stubSchools.resolves(fail);
    chai.expect(await EventsService.deleteExpired(_ctx)).to.deep.equal(fail);
    chai.expect(stubDelete.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the cleanup runs every day, or as often as the expiry when it is shorter; its failures are only logged
   */
  it('should run the cleanup of the expired events regularly', async () => {
    // stub: the clock (the init starts the timer again), the schools (none: only the global log)
    const clock = sinon.useFakeTimers({ shouldClearNativeTimers: true });
    const stubSchools = sinon.stub(SchoolsRest, 'getAll').resolves({ status: 200, value: [] });
    sinon.stub(DbOpsUtils, 'deleteAll').resolves({ status: 200, value: 0 });
    const interval = EventsConstants.ExpiredCleanupInterval * 1000;

    // call: the init, then one interval
    await EventsService.init();
    await clock.tickAsync(interval);

    // check: run once, by the user of the cleanup
    chai.expect(stubSchools.callCount).to.equal(1);
    chai.expect(stubSchools.firstCall.args[1].userID).to.equal(EventsConstants.NoLoginUsers.ExpiredCleanup);

    // case: it fails, or it throws: only logged, it runs again later
    stubSchools.resolves(fail);
    await clock.tickAsync(interval);
    stubSchools.rejects(new Error('Database failure'));
    await clock.tickAsync(interval);
    chai.expect(stubSchools.callCount).to.equal(3);

    // case: an expiry of 10 minutes: checked every 10 minutes
    const previous = process.env.SMALL_API_EVENTS_EXPIRES_IN;
    process.env.SMALL_API_EVENTS_EXPIRES_IN = '600';
    stubSchools.resetHistory();
    stubSchools.resolves({ status: 200, value: [] });
    await EventsService.init();
    await clock.tickAsync(600 * 1000);
    chai.expect(stubSchools.callCount).to.equal(1);
    await clock.tickAsync(600 * 1000);
    chai.expect(stubSchools.callCount).to.equal(2);

    // restore
    if (previous === undefined) {
      delete process.env.SMALL_API_EVENTS_EXPIRES_IN;
    } else {
      process.env.SMALL_API_EVENTS_EXPIRES_IN = previous;
    }
  }).timeout(10000);
});
