const sinon = require('sinon');
const chai = require('chai');

const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncNotificationsService = require('../../../services/resync/resync.notifications.service.js');
const ResyncQueueService = require('../../../services/resync/resync.queue.service.js');

/**
 * the execution queues, one for each target service
 */
describe('Resync Queue Service', function () {
  const { Notify, Resync } = ResyncConstants.Work;
  const done = { status: 200, value: true };
  const getCtx = (tenantID) => ({ reqID: 'testReq', lang: 'en', tenantID });
  const put = (work, targetServiceName, schoolID) => {
    return ResyncQueueService.put(work, targetServiceName, getCtx(schoolID));
  };

  // the works that were started: ['notify students A', ...], and how each one ends: ends['notify students A'](result)
  let started = [];
  let ends = {};

  // the works in the background that can go on do it
  const waitNextTurn = () => new Promise((resolve) => setImmediate(resolve));
  const end = async (name, result = done) => {
    ends[name](result);
    await waitNextTurn();
  };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(ResyncConstants.Limits, 'MaxRunningQueueEntries').value(2);
    started = [];
    ends = {};

    // stub: a work ends when the test says it
    const doWork = (work) => async (targetServiceName, _ctx) => {
      const name = `${work} ${targetServiceName} ${_ctx.tenantID}`;
      started.push(name);
      return await new Promise((resolve) => (ends[name] = resolve));
    };
    sinon.stub(ResyncNotificationsService, 'notifyTargetService').callsFake(doWork(Notify));
    sinon.stub(ResyncAllService, 'resyncTargetService').callsFake(doWork(Resync));
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a queue does MaxRunningQueueEntries at the same time, the next ones in their order; the same one is not added again
   * while it waits
   */
  it('should execute some entries at a time', async () => {
    const works = [];
    for (const [work, schoolID] of [
      [Notify, 'A'],
      [Notify, 'B'],
      [Notify, 'C'],
      [Resync, 'C'],
      [Notify, 'C'],
    ]) {
      works.push(put(work, 'students', schoolID));
    }
    chai.expect(started).to.deep.equal(['notify students A', 'notify students B']);
    chai.expect(works[4]).to.equal(works[2]); // the same entry
    chai.expect(works[3]).to.not.equal(works[2]); // another work

    // each one that ends starts the next one, and gives its result
    await end('notify students B');
    chai.expect(started.slice(2)).to.deep.equal(['notify students C']);
    const fail = { status: 503, error: { message: 'Failed' } };
    await end('notify students A', fail);
    chai.expect(started.slice(3)).to.deep.equal(['resync students C']);
    chai.expect(await works[0]).to.deep.equal(fail);
    chai.expect(await works[1]).to.deep.equal(done);

    // C again: it does not wait anymore, so it is a new entry
    const again = put(Notify, 'students', 'C');
    chai.expect(again).to.not.equal(works[2]);
    await end('notify students C');
    chai.expect(started.slice(4)).to.deep.equal(['notify students C']);
    await end('notify students C');
    await end('resync students C');
    chai.expect(await Promise.all([...works.slice(2), again])).to.deep.equal([done, done, done, done]);
  }).timeout(10000);

  /**
   * a target service that hangs, in more schools than its queue does at the same time: the other ones are still done
   */
  it('should not wait for another target service', async () => {
    const works = ['A', 'B', 'C'].map((schoolID) => put(Notify, 'students', schoolID));
    works.push(put(Notify, 'schedules', 'A'));
    chai.expect(started).to.deep.equal(['notify students A', 'notify students B', 'notify schedules A']);
    await end('notify schedules A');
    chai.expect(await works[3]).to.deep.equal(done);
    works.push(put(Resync, 'schedules', 'B'));
    chai.expect(started.slice(3)).to.deep.equal(['resync schedules B']);

    await end('resync schedules B');
    for (const schoolID of ['A', 'B', 'C']) {
      await end(`notify students ${schoolID}`);
    }
    await Promise.all(works);
  }).timeout(10000);

  /**
   * a work that throws: its promise is not rejected, and the next one is done
   */
  it('should go on after a work that has thrown', async () => {
    ResyncAllService.resyncTargetService.rejects(new Error('Stopped'));
    const works = ['A', 'B', 'C'].map((schoolID) => put(Resync, 'students', schoolID));
    for (const { status, error } of await Promise.all(works)) {
      chai.expect([status, error.message]).to.deep.equal([500, 'Stopped']);
    }
  }).timeout(10000);
});
