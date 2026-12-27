const chai = require('chai');
const sinon = require('sinon');
const { MongoRuntimeError, Timestamp } = require('mongodb');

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
   * a stream that gives these changes, then waits, or fails with an error
   */
  const getStream = (changes, failure) => {
    const next = async () => {
      if (changes.length) {
        return changes.shift();
      }
      return failure ? Promise.reject(failure) : new Promise(() => {});
    };
    return { tryNext: next, next, close: sinon.stub().resolves() };
  };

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
   * the changes come after the stream is open, from one minute before the time of the database, with the changed objects
   */
  it('should give the changes from one minute ago', async () => {
    const stream = getStream([null, { name: 'first' }, { name: 'second' }]);
    const db = { command: sinon.stub().resolves({ operationTime: now }), watch: sinon.stub().returns(stream) };

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, { maxTimeMS: 30000 });
    await waitFor(3);

    // check
    chai.expect(calls).to.deep.equal(['open', 'first', 'second']);
    const [usedPipeline, options] = db.watch.firstCall.args;
    chai.expect(usedPipeline).to.equal(pipeline);
    chai.expect(options.fullDocument).to.equal('updateLookup');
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
    const lost = getStream([null, { name: 'first' }], new Error('connection closed'));
    const db = { command: sinon.stub().resolves({ operationTime: now }), watch: sinon.stub() };
    db.watch.onFirstCall().returns(lost);
    db.watch.onSecondCall().returns(getStream([{ name: 'first' }, { name: 'second' }]));

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(6);

    // check
    chai.expect(calls).to.deep.equal(['open', 'first', 'lost', 'open', 'first', 'second']);
    chai.expect(lost.close.callCount).to.equal(1);
    chai.expect(db.watch.secondCall.args[1].startAtOperationTime).to.not.equal(undefined);
  }).timeout(10000);

  /**
   * the database was dropped (the server ends the stream), or has not kept the changes of the last minute: the stream is
   * opened from now on, otherwise it would fail the same way again
   */
  it('should open a stream from now on after a drop or a lost history', async () => {
    const isEnded = new MongoRuntimeError('ChangeStream is closed');
    const isHistoryLost = Object.assign(new Error('the resume point may no longer be in the oplog'), { code: 286 });
    for (const failure of [isEnded, isHistoryLost]) {
      calls = [];
      const db = { command: sinon.stub().resolves({ operationTime: now }), watch: sinon.stub() };
      db.watch.onFirstCall().returns(getStream([], failure));
      db.watch.onSecondCall().returns(getStream([null]));

      // call
      follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
      await waitFor(2);

      // check
      chai.expect(calls, failure.message).to.deep.equal(['lost', 'open']);
      chai.expect(db.watch.secondCall.args[1], failure.message).to.deep.equal({ fullDocument: 'updateLookup' });
      await follower.close();
    }
  }).timeout(10000);

  /**
   * a database that is not a replica set has no change streams: never open, and it is not asked for one
   */
  it('should stay lost without a replica set', async () => {
    const db = { command: sinon.stub().resolves({ ok: 1 }), watch: sinon.stub() };

    // call
    follower = DbChangeStreamUtils.follow(db, pipeline, handlers, {});
    await waitFor(2);

    // check
    chai.expect(calls.slice(0, 2)).to.deep.equal(['lost', 'lost']);
    chai.expect(db.watch.callCount).to.equal(0);
  }).timeout(10000);
});
