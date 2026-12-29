/**
 * Database change stream utils: follow the changes of a database (the change streams of MongoDB, only on a replica set)
 *
 * a stream that is lost is opened again after a pause; the changes made meanwhile are not known, so the application is
 * told when it is open (from then on it is given every change) and when it is lost: any disconnection, also a database
 * that does not answer anymore
 */
const { Timestamp } = require('mongodb');

const CommonUtils = require('./common.utils.js');

const Constants = {
  // a stream is opened this much in the past, in seconds: a secondary may still answer an object as it was before the
  // opening, and the change that made it older is then given too
  PastTime: 60,

  // an open stream has an answer every second (the changes, or that there is none); without one for this long, in
  // seconds, it is lost: the network or the server stopped without closing the connection
  AnswerTime: 5,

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
   * open the stream: a cursor of the stage $changeStream
   * not db.watch: after a disconnection the driver opens such a stream again by itself and tells nobody, so the
   * application would not know that the changes are missing meanwhile
   */
  openStream: async (follower) => {
    const { db, pipeline, options } = follower;
    const stage = {};
    if (follower.isFromPast) {
      stage.startAtOperationTime = await Private.getPastTime(db, options);
    }

    follower.stream = db.aggregate([{ $changeStream: stage }, ...pipeline]);
  },

  /**
   * the next change of the stream, or null (no change for a second); an error when the stream is lost: disconnected,
   * without an answer for AnswerTime, or ended by the server
   */
  getNextChange: async (stream) => {
    // the seconds are counted one by one: when this process was busy (hashing passwords), an answer that waits is not
    // taken for a missing one
    let timer = null;
    const noAnswer = new Promise((resolve, reject) => {
      let seconds = 0;
      timer = setInterval(() => {
        seconds += 1;
        if (seconds >= Constants.AnswerTime) {
          reject(new Error(`No answer from the database for ${seconds} s`));
        }
      }, 1000);
      timer.unref();
    });

    try {
      const change = await Promise.race([stream.tryNext(), noAnswer]);
      if (!change && stream.closed) {
        throw Object.assign(new Error('The database ended the stream'), { isEndedByServer: true });
      }

      return change;
    } finally {
      clearInterval(timer);
    }
  },

  /**
   * open the stream and give its changes one after the other; it ends only with an error (the stream was lost or closed)
   */
  readChanges: async (follower) => {
    const { handlers } = follower;

    // open it: its first read (null: no change yet)
    await Private.openStream(follower);
    let change = await Private.getNextChange(follower.stream);
    console.log('\nDB change stream: open');
    follower.failures = 0;
    handlers.onOpen();

    // its changes: each one as it comes
    for (;;) {
      if (change) {
        handlers.onChange(change);
      }

      change = await Private.getNextChange(follower.stream);
    }
  },

  /**
   * if a lost stream is opened again from the past (PastTime), or only from now on: the database has not kept the
   * changes of that time, or it was dropped (the server ended the stream, without a failure: from the past the stream
   * would meet the same drop again)
   */
  isReopenedFromPast: (e) => {
    const isHistoryLost = e?.code === Constants.HistoryLostCode;
    return !isHistoryLost && !e?.isEndedByServer;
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

      // 1. lost: tell the application before anything else
      follower.handlers.onLost();

      // 2. close the lost stream
      // a database that does not answer does not answer the close either, and the stream would not be opened
      // again until then
      /* no await */ Private.closeStream(follower);

      // 3. wait, then open it again
      await Private.pause(follower);
    }
  },

  /**
   * close the current stream (a stream that failed may be closed already)
   */
  closeStream: async (follower) => {
    const { stream } = follower;
    follower.stream = null;
    try {
      await stream?.close();
    } catch (e) {
      console.log(`\nDB change stream: failed to close. Error: ${CommonUtils.getLogError(e)}`);
    }
  },
};

const Public = {
  Constants,

  /**
   * follow the changes of a database, in the background
   * pipeline: the changes that are asked (the stages of an aggregation: [{ $match: { operationType: 'insert' } }])
   * handlers: {
   *   onOpen(): every change is given from now on, and the ones of the last minute (PastTime)
   *   onChange(change): a change { operationType, ns: { coll }, documentKey: { _id }, updateDescription?:
   *     { updatedFields } }; an updated object is not in it, only its fields that changed
   *   onLost(): disconnected, the changes are not known anymore, until the next onOpen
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

    // it ends only when the application closes the stream
    /* no await */ Private.run(follower);

    return {
      close: async () => {
        follower.isClosed = true;
        await Private.closeStream(follower);
      },
    };
  },
};

module.exports = { ...Public };
