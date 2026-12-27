const chai = require('chai');
const sinon = require('sinon');

const CommonUtils = require('../../utils/common.utils.js');
const QueueUtils = require('../../utils/queue.utils.js');

describe('Queue Utils Run', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a login that ends when the test says so (end); started: the names of the logins that run, in their order
   */
  const getLogin = (name, started) => {
    const login = {};
    const ended = new Promise((resolve) => {
      login.end = resolve;
    });
    login.fn = async () => {
      started.push(name);
      await ended;
      return { status: 200, value: name };
    };
    return login;
  };

  /**
   * only some run at the same time, the next ones run in the order in which they came
   */
  it('should run two at the same time, the next ones in their order', async () => {
    const queue = QueueUtils.create({ maxRunning: 2 });
    const started = [];
    const jane = getLogin('jane', started);
    const john = getLogin('john', started);
    const mary = getLogin('mary', started);
    const david = getLogin('david', started);

    // call: four at once, two run
    const runs = [jane, john, mary, david].map((login) => QueueUtils.run(queue, login.fn));
    await CommonUtils.sleep(1);
    chai.expect(started).to.deep.equal(['jane', 'john']);

    // john ends: mary, who came first, runs
    john.end();
    await CommonUtils.sleep(1);
    chai.expect(started).to.deep.equal(['jane', 'john', 'mary']);

    // all end: each one has its own answer, and all the places are free
    [jane, mary, david].forEach((login) => login.end());
    const res = await Promise.all(runs);
    chai.expect(res.map((r) => r.value)).to.deep.equal(['jane', 'john', 'mary', 'david']);
    chai.expect(started).to.deep.equal(['jane', 'john', 'mary', 'david']);
    chai.expect(queue.running).to.equal(0);
    chai.expect(queue.waiting).to.have.lengthOf(0);
  });

  /**
   * a function that fails gives its place to the next one, and its exception to its caller
   */
  it('should give the place of a failed one to the next one', async () => {
    const queue = QueueUtils.create({ maxRunning: 1 });

    // call
    const failed = QueueUtils.run(queue, async () => {
      throw new Error('Test failure');
    });
    const next = QueueUtils.run(queue, async () => ({ status: 200, value: 'john' }));

    // check
    const e = await failed.catch((error) => error);
    chai.expect(e.message).to.equal('Test failure');
    chai.expect(await next).to.deep.equal({ status: 200, value: 'john' });
    chai.expect(queue.running).to.equal(0);
  });

  /**
   * a turn that comes too late does not run the function (503); without a limit it runs
   */
  it('should not run a function that waited longer than its limit', async () => {
    const queue = QueueUtils.create({ maxRunning: 1 });
    const started = [];
    const jane = getLogin('jane', started);
    const stubDuration = sinon.stub(CommonUtils, 'getDuration').returns(0);

    // jane runs; john (at most 20 seconds) and mary (as long as needed) wait 21 seconds
    const first = QueueUtils.run(queue, jane.fn, { maxWait: 20 });
    const john = getLogin('john', started);
    const mary = getLogin('mary', started);
    const late = QueueUtils.run(queue, john.fn, { maxWait: 20 });
    const patient = QueueUtils.run(queue, mary.fn);
    await CommonUtils.sleep(1);
    stubDuration.returns(21 * 1000);
    jane.end();
    mary.end();

    // check
    chai.expect((await first).status).to.equal(200);
    const res = await late;
    chai.expect(res.status).to.equal(503);
    chai.expect(res.error.message).to.equal('The turn came after 21000 ms');
    chai.expect((await patient).value).to.equal('mary');
    chai.expect(started).to.deep.equal(['jane', 'mary']);
    chai.expect(queue.running).to.equal(0);
  });
});
