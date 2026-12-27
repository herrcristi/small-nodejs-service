/**
 * Queue utils: a work that takes a lot of the processor (or of the memory) runs only a few times at the same time; the
 * next ones wait for their turn, in the order in which they came
 *
 * a queue is made by create and given to the other functions, as the cache of CacheUtils
 *
 * the examples are about the logins of jane, john and mary, in a queue that runs two at the same time
 */
const CommonUtils = require('./common.utils.js');

const Private = {
  /**
   * wait for a turn: at once when a place is free, otherwise when one that runs ends
   * example: jane and john log in -> both run; mary logs in -> she waits
   */
  waitTurn: async (queue) => {
    if (queue.running < queue.maxRunning) {
      queue.running += 1;
      return;
    }
    await new Promise((resolve) => queue.waiting.push(resolve));
  },

  /**
   * a turn ends: its place goes to the first one that waits, otherwise it is free
   * example: jane ends -> mary runs (john and mary: still two); john and mary end -> no one runs
   */
  endTurn: (queue) => {
    const startNext = queue.waiting.shift();
    if (startNext) {
      startNext();
      return;
    }
    queue.running -= 1;
  },
};

const Public = {
  /**
   * a new queue
   * config: { maxRunning } how many run at the same time
   */
  create: (config) => {
    return { maxRunning: config.maxRunning, running: 0, waiting: [] };
  },

  /**
   * run a function when its turn comes
   * options: { maxWait? } in seconds: a turn that comes later does not run the function (the one who asked has probably
   *   left), so the next ones do not wait for it; none: it waits as long as needed
   * example: maxWait 20, mary waited 3 seconds -> her login runs; she waited 21 seconds -> { status: 503, error }
   * returns the answer of the function, or { status: 503, error }
   */
  run: async (queue, fn, options) => {
    const startTime = CommonUtils.getStartTime();
    await Private.waitTurn(queue);

    try {
      const waited = CommonUtils.getDuration(startTime);
      if (options?.maxWait && waited > options.maxWait * 1000) {
        const msg = `The turn came after ${waited} ms`;
        return { status: 503, error: { message: msg, error: new Error(msg) } };
      }
      return await fn();
    } finally {
      Private.endTurn(queue);
    }
  },
};

module.exports = { ...Public };
