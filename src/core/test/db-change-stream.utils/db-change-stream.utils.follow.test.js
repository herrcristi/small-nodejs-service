const chai = require('chai');
const sinon = require('sinon');
const { Timestamp } = require('mongodb');

const DbChangeStreamUtils = require('../../utils/db-change-stream.utils.js');

/**
 * the stream is a stub here (how it opens, gives its changes and is lost); the change streams of a real database are in
 * the functional tests of the cache (functional.cache.test.js)
 */
describe('Db Change Stream Utils Follow', function () {
  const now = new Timestamp({ t: 1800000000, i: 5 });
  const pipeline = [{ $match: { operationType: 'insert' } }];
  let follower = null;
  let calls = [];
  const handlers = {
    onOpen: () => calls.push('open'),
    onChange: (change) => calls.push(change.name),
    onLost: () => calls.push('lost'),
  };

  /**
   * a stream that gives these changes, then has no change (null, again and again), or does what the test asks at its end
   */
  const getStream = (changes, onEnd = null) => {
    const noChange = () => new Promise((resolve) => setTimeout(() => resolve(null), 10));
    const stream = { closed: false, close: sinon.stub().resolves() };
    stream.tryNext = async () => {
      if (changes.length) {
        return changes.shift();
      }
      return onEnd ? onEnd(stream) : noChange();
    };
    return stream;
  };
  const fail = (e) => () => Promise.reject(e);

  const waitFor = async (count) => {
    for (let i = 0; i < 400 && calls.length < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  before(async function () {});

  beforeEach(async function () {
    calls = [];
    sinon.stub(DbChangeStreamUtils.Constants.Retry, 'Delay').value(1);
  });

  afterEach(async function () {
    await follower?.close();
    follower = null;
    sinon.restore();
  });

  after(async function () {});

  /**
   * the changes come after the stream is open, from one minute before the time of the database
   */
  it('should give the changes from one minute ago', async () => {
    const stream = getStream([null, { name: 'first' }, { name: 'second' }]);
    const db = { command: sinon.stub().resolves({ operationTime: now }), aggregate: sinon.stub().returns(stream) };

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, { maxTimeMS: 30000 });
    await waitFor(3);

    // check
    chai.expect(calls).to.deep.equal(['open', 'first', 'second']);
    const [{ $changeStream: options }, ...usedPipeline] = db.aggregate.firstCall.args[0];
    chai.expect(usedPipeline).to.deep.equal(pipeline);
    chai.expect(Object.keys(options)).to.deep.equal(['startAtOperationTime']); // not the changed objects
    chai.expect(options.startAtOperationTime.getHighBitsUnsigned()).to.equal(1800000000 - 60);
    chai.expect(db.command.firstCall.args[0]).to.deep.equal({ ping: 1, maxTimeMS: 30000 });

    // call: closed by the application: it is not lost, not opened again
    await follower.close();
    chai.expect(stream.close.callCount).to.equal(1);
    chai.expect(calls).to.have.length(3);
  }).timeout(10000);

  /**
   * a stream that is lost: the application is told, then it is opened again from the past
   */
  it('should open a lost stream again', async () => {
    const lost = getStream([null, { name: 'first' }], fail(new Error('connection closed')));
    const db = { command: sinon.stub().resolves({ operationTime: now }), aggregate: sinon.stub() };
    db.aggregate.onFirstCall().returns(lost);
    db.aggregate.onSecondCall().returns(getStream([{ name: 'first' }, { name: 'second' }]));

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(6);

    // check
    chai.expect(calls).to.deep.equal(['open', 'first', 'lost', 'open', 'first', 'second']);
    chai.expect(lost.close.callCount).to.equal(1);
    chai.expect(db.aggregate.secondCall.args[0][0].$changeStream.startAtOperationTime).to.not.equal(undefined);
  }).timeout(10000);

  /**
   * a database that does not answer anymore, without closing the connection (the network, a frozen server): lost after
   * AnswerTime, also when the stream can not be closed
   */
  it('should lose a stream that does not answer', async () => {
    sinon.stub(DbChangeStreamUtils.Constants, 'AnswerTime').value(1);
    const silent = getStream([null, { name: 'first' }], () => new Promise(() => {}));
    silent.close = sinon.stub().returns(new Promise(() => {}));
    const db = { command: sinon.stub().resolves({ operationTime: now }), aggregate: sinon.stub() };
    db.aggregate.onFirstCall().returns(silent);
    db.aggregate.onSecondCall().returns(getStream([null]));

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(4);

    // check
    chai.expect(calls).to.deep.equal(['open', 'first', 'lost', 'open']);
    chai.expect(silent.close.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a process that is busy (many passwords to hash) reads the answers later: the stream is not lost
   */
  it('should not lose a stream while the process is busy', async () => {
    sinon.stub(DbChangeStreamUtils.Constants, 'AnswerTime').value(2);
    const db = { command: sinon.stub().resolves({ operationTime: now }), aggregate: sinon.stub() };
    db.aggregate.returns(getStream([null, { name: 'first' }]));
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(2);

    // call: nothing else runs for longer than AnswerTime
    const end = Date.now() + 2200;
    while (Date.now() < end);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // check
    chai.expect(calls).to.deep.equal(['open', 'first']);
  }).timeout(10000);

  /**
   * the database was dropped (the server ends the stream), or has not kept the changes of the last minute: the stream is
   * opened from now on, otherwise it would fail the same way again
   */
  it('should open a stream from now on after a drop or a lost history', async () => {
    const historyLost = Object.assign(new Error('the resume point may no longer be in the oplog'), { code: 286 });
    const cases = {
      dropped: (stream) => {
        stream.closed = true; // as the cursor of the driver: no change, and closed
        return null;
      },
      historyLost: fail(historyLost),
    };
    for (const [name, onEnd] of Object.entries(cases)) {
      calls = [];
      const db = { command: sinon.stub().resolves({ operationTime: now }), aggregate: sinon.stub() };
      db.aggregate.onFirstCall().returns(getStream([], onEnd));
      db.aggregate.onSecondCall().returns(getStream([null]));

      // call
      follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
      await waitFor(2);

      // check
      chai.expect(calls, name).to.deep.equal(['lost', 'open']);
      chai.expect(db.aggregate.secondCall.args[0][0], name).to.deep.equal({ $changeStream: {} });
      await follower.close();
    }
  }).timeout(10000);

  /**
   * a database that is not a replica set has no change streams: never open, and it is not asked for one
   */
  it('should stay lost without a replica set', async () => {
    const db = { command: sinon.stub().resolves({ ok: 1 }), aggregate: sinon.stub() };

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(2);

    // check
    chai.expect(calls.slice(0, 2)).to.deep.equal(['lost', 'lost']);
    chai.expect(db.aggregate.callCount).to.equal(0);
  }).timeout(10000);
});
