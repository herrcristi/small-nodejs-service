/**
 * Database change stream utils: follow the changes of a database (the change streams of MongoDB, only on a replica set)
 *
 * a stream that is lost is opened again after a pause; the changes made meanwhile are not known, so the application is
 * told when it is open (from then on it is given every change) and when it is lost
 */
const { MongoRuntimeError, Timestamp } = require('mongodb');

const CommonUtils = require('./common.utils.js');

const Constants = {
  // a stream is opened this much in the past, in seconds: a secondary may still answer an object as it was before the
  // opening, and the change that made it older is then given too
  PastTime: 60,

  // the pause before a lost stream is opened again (in ms): it doubles after each failure, up to MaxDelay
  Retry: {
    Delay: 1000,
    MaxDelay: 60 * 1000,
  },

  // the error of MongoDB for a stream opened before the oldest change it has kept (its oplog)
  HistoryLostCode: 286,
};

const Private = {
  /**
   * the time from which the changes are asked: PastTime before the time of the database
   * example: the time of the database is 12:00:00 -> 11:59:00
   * a database that is not a replica set has no such time, and no change stream: an error is thrown
   */
  getPastTime: async (db, options) => {
    const answer = await db.command({ ping: 1, maxTimeMS: options.maxTimeMS });
    if (!answer.operationTime) {
      throw new Error('The database is not a replica set, it has no change streams');
    }
    const seconds = answer.operationTime.getHighBitsUnsigned();
    return new Timestamp({ t: seconds - Constants.PastTime, i: 1 });
  },

  /**
   * open the stream and give its changes one after the other; it ends only with an error (the stream was lost or closed)
   */
  readChanges: async (follower) => {
    const { db, pipeline, handlers, options } = follower;

    // open it: its first read (null: no change yet)
    const streamOptions = { fullDocument: 'updateLookup' };
    if (follower.isFromPast) {
      streamOptions.startAtOperationTime = await Private.getPastTime(db, options);
    }
    follower.stream = db.watch(pipeline, streamOptions);
    let change = await follower.stream.tryNext();
    console.log('\nDB change stream: open');
    follower.failures = 0;
    handlers.onOpen();

    // its changes: each one as it comes
    for (;;) {
      if (change) {
        handlers.onChange(change);
      }
      change = await follower.stream.next();
    }
  },

  /**
   * if a lost stream is opened again from the past (PastTime), or only from now on: the database has not kept the
   * changes of that time, or it was dropped (the server ended the stream, without a failure: from the past the stream
   * would meet the same drop again)
   */
  isReopenedFromPast: (e) => {
    const isHistoryLost = e?.code === Constants.HistoryLostCode;
    const isEndedByServer = e instanceof MongoRuntimeError;
    return !isHistoryLost && !isEndedByServer;
  },

  /**
   * the pause before the stream is opened again: 1 s, 2 s, 4 s, ... up to MaxDelay (it does not keep the process alive)
   */
  pause: async (follower) => {
    const delay = Math.min(Constants.Retry.MaxDelay, Constants.Retry.Delay * 2 ** follower.failures);
    follower.failures += 1;
    console.log(`\nDB change stream: opened again in ${delay} ms`);
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, delay);
      timer.unref();
    });
  },

  /**
   * keep the stream open until it is closed by the application
   */
  run: async (follower) => {
    while (!follower.isClosed) {
      try {
        await Private.readChanges(follower);
      } catch (e) {
        if (follower.isClosed) {
          return;
        }
        console.log(`\nDB change stream: lost. Error: ${CommonUtils.getLogError(e)}`);
        follower.isFromPast = Private.isReopenedFromPast(e);
      }

      // lost: the application is told before anything else, then it is opened again
      follower.handlers.onLost();
      await Private.closeStream(follower);
      await Private.pause(follower);
    }
  },

  /**
   * close the current stream (a stream that failed may be closed already)
   */
  closeStream: async (follower) => {
    try {
      await follower.stream?.close();
    } catch (e) {
      console.log(`\nDB change stream: failed to close. Error: ${CommonUtils.getLogError(e)}`);
    }
    follower.stream = null;
  },
};

const Public = {
  Constants,

  /**
   * follow the changes of a database, in the background
   * pipeline: the changes that are asked (the stages of an aggregation: [{ $match: { operationType: 'insert' } }])
   * handlers: {
   *   onOpen(): every change is given from now on, and the ones of the last minute (PastTime)
   *   onChange(change): a change { operationType, ns: { coll }, documentKey: { _id }, fullDocument? }; the changed object
   *     is in fullDocument, as it is now (null when it was deleted meanwhile)
   *   onLost(): the changes are not known anymore, until the next onOpen
   * }
   * options: { maxTimeMS } the time limit of a database call
   * returns { close }: close() ends it
   */
  follow: (db, pipeline, handlers, options) => {
    const follower = {
      db,
      pipeline,
      handlers,
      options,
      stream: null,
      isFromPast: true,
      isClosed: false,
      failures: 0, // the failures since it was open
    };
    Private.run(follower);

    return {
      close: async () => {
        follower.isClosed = true;
        await Private.closeStream(follower);
      },
    };
  },
};

module.exports = { ...Public };
