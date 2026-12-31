const sinon = require('sinon');
const chai = require('chai');

const ConfigSettings = require('../../../services/config.settings.js');
const EventsService = require('../../../services/events/events.service.js');
const EventsDatabase = require('../../../services/events/events.database.js');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');

describe('Events Functional', function () {
  const _ctx = { reqID: 'Test-Events', lang: 'en' };
  const schoolCtx = { ..._ctx, tenantID: TestConstants.Schools[0].id }; // a school of the list of the schools

  // the events of the test, created some time ago
  const day = 24 * 60 * 60 * 1000;
  const createdAgo = (ms) => new Date(Date.now() - ms).toISOString();
  const newEvent = (id, createdTimestamp) => ({
    id,
    type: 'event',
    severity: 'info',
    messageID: 'users.login',
    name: 'users.login',
    target: { id: 'user1', name: 'Jane Smith', type: 'user' },
    args: [],
    user: { id: 'user1', username: 'jane.smith@testdomain.test' },
    createdTimestamp,
  });

  beforeEach(async function () {
    await TestsUtils.initDatabase(_ctx);
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * the columns of the list that can be sorted (a school can have very many events): a page is read from an index
   */
  it('should read the pages of the list from an index', async () => {
    for (const ctx of [_ctx, schoolCtx]) {
      const collection = await EventsDatabase.collection(ctx);
      for (const field of ['createdTimestamp', 'severity']) {
        for (const direction of [1, -1]) {
          const read = collection
            .find({})
            .sort({ [field]: direction })
            .limit(50);
          const { queryPlanner } = await read.explain('queryPlanner');

          // SORT: the events are sorted in the memory, COLLSCAN: all of them are read
          const plan = JSON.stringify(queryPlanner.winningPlan);
          chai.expect(plan, field).to.include('IXSCAN');
          chai.expect(plan, field).to.not.match(/"SORT"|COLLSCAN/);
        }
      }
    }
  }).timeout(10000);

  /**
   * the events older than their expiry (5 years by default) are removed, in the global log and in the log of a
   * school (from the list of the schools); the newer ones are kept
   */
  it('should remove the expired events', async () => {
    const expiresIn = ConfigSettings.getEventsExpiresIn() * 1000;

    // the global log and the log of a school: one event a day older than the expiry, one a day newer, one of now
    for (const ctx of [_ctx, schoolCtx]) {
      const collection = await EventsDatabase.collection(ctx);
      await collection.insertMany([
        newEvent('expiry-old', createdAgo(expiresIn + day)),
        newEvent('expiry-kept', createdAgo(expiresIn - day)),
        newEvent('expiry-now', createdAgo(0)),
      ]);
    }

    // call
    const res = await EventsService.deleteExpired(_ctx);

    // check: at least the two old events (another test may have left an old event)
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.be.at.least(2);
    for (const ctx of [_ctx, schoolCtx]) {
      const collection = await EventsDatabase.collection(ctx);
      const events = await collection.find({ id: { $regex: '^expiry-' } }, { projection: { _id: 0, id: 1 } }).toArray();
      chai.expect(events.map((event) => event.id).sort(), ctx.tenantID).to.deep.equal(['expiry-kept', 'expiry-now']);
    }

    // case: again: nothing more to remove in these logs
    const resAgain = await EventsService.deleteExpired(_ctx);
    chai.expect(resAgain).to.deep.equal({ status: 200, value: 0 });
  }).timeout(20000);
});
