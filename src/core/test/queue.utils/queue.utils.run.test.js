const chai = require('chai');
const sinon = require('sinon');

const CommonUtils = require('../../utils/common.utils.js');
const QueueUtils = require('../../utils/queue.utils.js');

describe('Queue Utils Run', function () {
  const { High, Medium } = QueueUtils.Constants.Priority;

  // one at the same time, 3 high ones then a medium one, room for 20 turns
  const config = {
    maxRunning: 1,
    turns: { high: 3, medium: 1 },
    turnTime: 1000,
    maxWait: 20 * 1000,
    refuseDelay: 1000,
  };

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
   * run some functions that only add their name to started (they end at once)
   */
  const runAll = (queue, priority, names, started) => {
    return names.map((name) => QueueUtils.run(queue, priority, async () => started.push(name)));
  };

  /**
   * nobody runs or waits
   */
  const checkEmpty = (queue) => {
    chai.expect(queue.running).to.equal(0);
    chai.expect(queue.waiting).to.deep.equal({ high: [], medium: [] });
  };

  /**
   * only some run at the same time, the next ones run in the order in which they came
   */
  it('should run two at the same time, the next ones in their order', async () => {
    const queue = QueueUtils.create({ ...config, maxRunning: 2 });
    const started = [];
    const jane = getLogin('jane', started);
    const john = getLogin('john', started);
    const mary = getLogin('mary', started);
    const david = getLogin('david', started);

    // call: four at once, two run
    const runs = [jane, john, mary, david].map((login) => QueueUtils.run(queue, Medium, login.fn));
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
    checkEmpty(queue);
  });

  /**
   * the high ones go first, also when they came later, and a medium one runs after some of them (turns)
   */
  it('should run some high ones, then a medium one, and so on', async () => {
    const tests = [
      { turns: { high: 3, medium: 1 }, expected: ['h1', 'h2', 'h3', 'm1', 'h4', 'h5', 'm2', 'm3', 'm4'] },
      { turns: { high: 2, medium: 2 }, expected: ['h1', 'h2', 'm1', 'm2', 'h3', 'h4', 'm3', 'm4', 'h5'] },
    ];
    for (const test of tests) {
      const queue = QueueUtils.create({ ...config, turns: test.turns });
      const started = [];

      // jane runs; the medium ones wait, then the high ones come
      const jane = getLogin('jane', started);
      const runs = [QueueUtils.run(queue, Medium, jane.fn)];
      runs.push(...runAll(queue, Medium, ['m1', 'm2', 'm3', 'm4'], started));
      runs.push(...runAll(queue, High, ['h1', 'h2', 'h3', 'h4', 'h5'], started));
      jane.end();
      await Promise.all(runs);

      // check
      chai.expect(started).to.deep.equal(['jane', ...test.expected]);
      checkEmpty(queue);
    }
  });

  /**
   * only high ones wait: one after the other, a place is not lost for a medium one that does not come; a medium one that
   * comes after them runs next
   */
  it('should run the high ones one after the other when no medium one waits', async () => {
    const queue = QueueUtils.create(config);
    const started = [];

    // call: 5 high ones, the last one waits for the test
    const runs = runAll(queue, High, ['h1', 'h2', 'h3', 'h4'], started);
    const last = getLogin('h5', started);
    runs.push(QueueUtils.run(queue, High, last.fn));
    await CommonUtils.sleep(1);
    chai.expect(started).to.deep.equal(['h1', 'h2', 'h3', 'h4', 'h5']);

    // the high ones had more than their turns: the medium one is next
    runs.push(...runAll(queue, High, ['h6'], started), ...runAll(queue, Medium, ['m1'], started));
    last.end();
    await Promise.all(runs);
    chai.expect(started.slice(5)).to.deep.equal(['m1', 'h6']);
    checkEmpty(queue);
  });

  /**
   * a function that fails gives its place to the next one, and its exception to its caller
   */
  it('should give the place of a failed one to the next one', async () => {
    const queue = QueueUtils.create(config);

    // call
    const failed = QueueUtils.run(queue, Medium, async () => {
      throw new Error('Test failure');
    });
    const next = QueueUtils.run(queue, Medium, async () => ({ status: 200, value: 'john' }));

    // check
    const e = await failed.catch((error) => error);
    chai.expect(e.message).to.equal('Test failure');
    chai.expect(await next).to.deep.equal({ status: 200, value: 'john' });
    checkEmpty(queue);
  });

  /**
   * too many wait: the next medium one is refused after a second (503), it does not wait for a turn that comes too late;
   * a high one still waits
   */
  it('should refuse a medium one that would wait too long, after a delay', async () => {
    // a turn takes 10 seconds, so in 20 seconds two have their turn
    const queue = QueueUtils.create({ ...config, turnTime: 10 * 1000 });
    const started = [];
    const stubSleep = sinon.stub(CommonUtils, 'sleep').resolves();

    // jane runs, john and mary wait
    const jane = getLogin('jane', started);
    const runs = [QueueUtils.run(queue, Medium, jane.fn), ...runAll(queue, Medium, ['john', 'mary'], started)];
    chai.expect(queue.waiting.medium).to.have.lengthOf(2);
    chai.expect(stubSleep.callCount).to.equal(0);

    // paul is refused after a second, while the others still wait
    const [refused] = await Promise.all(runAll(queue, Medium, ['paul'], started));
    chai.expect(refused.status).to.equal(503);
    chai.expect(refused.error.message).to.equal('Too many wait: 2');
    chai.expect(stubSleep.args).to.deep.equal([[config.refuseDelay]]);
    chai.expect(queue.waiting.medium).to.have.lengthOf(2);

    // anna is a high one: she waits
    runs.push(...runAll(queue, High, ['anna'], started));
    chai.expect(queue.waiting.high).to.have.lengthOf(1);

    // jane ends: only paul did not run
    jane.end();
    await Promise.all(runs);
    chai.expect(started).to.deep.equal(['jane', 'anna', 'john', 'mary']);
    checkEmpty(queue);
  });

  /**
   * the limit of a medium one counts the high and the medium ones that have their turn before it
   */
  it('should count the high and the medium ones for the limit', async () => {
    const tests = [
      // 2 high + 3 medium: all are before the next one
      { high: 2, medium: 3, turnsBefore: 5 },
      // 100 high + 2 medium: 3 high, medium, 3 high, medium, 3 high
      { high: 100, medium: 2, turnsBefore: 11 },
      // 100 high: only 3 are before the first medium one
      { high: 100, medium: 0, turnsBefore: 3 },
    ];
    const stubSleep = sinon.stub(CommonUtils, 'sleep').resolves();
    for (const test of tests) {
      // room for one more turn, then for none
      for (const room of [1, 0]) {
        const queue = QueueUtils.create({ ...config, maxWait: (test.turnsBefore + room) * config.turnTime });
        const started = [];
        stubSleep.resetHistory();

        // jane runs, the others wait (the medium ones first, so they are not refused)
        const jane = getLogin('jane', started);
        const runs = [QueueUtils.run(queue, Medium, jane.fn)];
        runs.push(...runAll(queue, Medium, new Array(test.medium).fill('medium'), started));
        runs.push(...runAll(queue, High, new Array(test.high).fill('high'), started));
        const [last] = runAll(queue, Medium, ['last'], started);
        jane.end();
        await Promise.all(runs);

        // check: it runs in the turn that was counted, or it is refused
        const res = await last;
        if (room) {
          chai.expect(started.indexOf('last')).to.equal(test.turnsBefore + 1); // after jane
          chai.expect(stubSleep.callCount).to.equal(0);
        } else {
          chai.expect(res.status).to.equal(503);
          chai.expect(res.error.message).to.equal(`Too many wait: ${test.turnsBefore}`);
          chai.expect(started).to.not.include('last');
        }
        checkEmpty(queue);
      }
    }
  });

  /**
   * a turn that comes too late does not run a medium one (503); a high one runs
   */
  it('should not run a medium one that waited too long', async () => {
    const queue = QueueUtils.create(config);
    const started = [];
    const stubDuration = sinon.stub(CommonUtils, 'getDuration').returns(0);

    // jane runs; john (medium) and anna (high) wait 21 seconds
    const jane = getLogin('jane', started);
    const first = QueueUtils.run(queue, Medium, jane.fn);
    const [late] = runAll(queue, Medium, ['john'], started);
    const [high] = runAll(queue, High, ['anna'], started);
    await CommonUtils.sleep(1);
    stubDuration.returns(21 * 1000);
    jane.end();

    // check
    chai.expect((await first).status).to.equal(200);
    const res = await late;
    chai.expect(res.status).to.equal(503);
    chai.expect(res.error.message).to.equal('The turn came after 21000 ms');
    await high;
    chai.expect(started).to.deep.equal(['jane', 'anna']);
    checkEmpty(queue);
  });
});
