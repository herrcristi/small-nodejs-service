/**
 * Queue utils: a work that takes a lot of the processor (or of the memory) runs only a few times at the same time; the
 * next ones wait for their turn. There are two priorities, each one with its own list, in the order in which they came:
 *   - high: goes first and waits as long as needed
 *   - medium: has its turns between the high ones (after 3 high, 1 medium: turns), so it never waits for all of them,
 *     and it waits a limited time (maxWait)
 *
 * a queue is made by create and given to the other functions, as the cache of CacheUtils
 *
 * the examples are about new passwords (high) and the logins of jane, john and mary (medium), in a queue that runs two at
 * the same time
 */
const CommonUtils = require('./common.utils.js');

const Constants = {
  Priority: {
    High: 'high',
    Medium: 'medium',
  },
};

const Private = {
  /**
   * the answer for a function that is not run
   */
  notRun: (msg) => {
    return { status: 503, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * how many turns can come before a medium one, so that it still has its turn in time (maxWait)
   * example: two run at the same time, a turn takes 100 ms, maxWait 20000 -> 200 turns one after the other, so 400
   */
  getMaxTurnsBefore: (queue) => {
    const turns = queue.maxWait / queue.turnTime;
    return Math.floor(turns * queue.maxRunning);
  },

  /**
   * how many turns come before the one of a new medium one: all the medium ones that wait, and the high ones that have
   * their turns between them (not all the high ones, when many wait)
   * example: jane and john wait -> 2 turns before mary; 5 new passwords wait too -> 7 (high and medium)
   *   100 new passwords wait -> 11: 3 high, jane, 3 high, john, 3 high, then mary
   */
  getTurnsBefore: (queue) => {
    const { turns, waiting } = queue;

    // example: mary is the third medium one -> 3 groups of 3 high ones
    const groups = Math.ceil((waiting.medium.length + 1) / turns.medium);
    const high = Math.min(waiting.high.length, groups * turns.high);
    return waiting.medium.length + high;
  },

  /**
   * wait for a turn: at once when a place is free, otherwise when one that runs ends
   * example: jane and john log in -> both run; mary logs in -> she waits
   */
  waitTurn: async (queue, priority) => {
    if (queue.running < queue.maxRunning) {
      queue.running += 1;
      return;
    }

    await new Promise((resolve) => queue.waiting[priority].push(resolve));
  },

  /**
   * the next one that waits: a high one, and a medium one after some high ones (turns); when only one list has someone,
   * the next one of this list
   * example: 5 new passwords and jane and john wait -> 3 high, jane, 2 high, john
   */
  getNext: (queue) => {
    const { turns, waiting, lastTurns } = queue;

    // the high ones had their turns: a medium one is next, when one waits
    const isMediumNext = lastTurns.high >= turns.high && waiting.medium.length > 0;
    if (waiting.high.length > 0 && !isMediumNext) {
      lastTurns.high += 1;
      return waiting.high.shift();
    }

    // the medium ones had their turns too: the high ones are next again
    lastTurns.medium += 1;
    if (lastTurns.medium >= turns.medium) {
      queue.lastTurns = { high: 0, medium: 0 };
    }

    return waiting.medium.shift();
  },

  /**
   * a turn ends: its place goes to the next one that waits, otherwise it is free
   * example: jane ends -> mary runs (john and mary: still two); john and mary end -> no one runs
   */
  endTurn: (queue) => {
    const startNext = Private.getNext(queue);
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
   * config: { maxRunning, turns, turnTime, maxWait, refuseDelay } the times are in ms
   *   maxRunning: how many run at the same time
   *   turns: { high, medium } when both wait: how many high ones have their turn, then how many medium ones
   *   turnTime: about how long a turn takes (it tells how many can wait)
   *   maxWait: the longest wait of a medium one
   *   refuseDelay: when too many wait, a medium one is refused after this time, so it does not ask again at once
   */
  create: (config) => {
    const { maxRunning, turns, turnTime, maxWait, refuseDelay } = config;
    const waiting = { high: [], medium: [] };
    const lastTurns = { high: 0, medium: 0 };
    return { maxRunning, turns, turnTime, maxWait, refuseDelay, running: 0, waiting, lastTurns };
  },

  /**
   * run a function when its turn comes
   * priority: Constants.Priority; a high one is always run, a medium one is not run when
   *   - too many wait already (high and medium), so its turn would come after maxWait: it does not wait for nothing, it
   *     is refused after refuseDelay
   *   - its turn still comes after maxWait (the turns took longer than turnTime): the one who asked has probably left
   * example: maxWait 20000, room for 400: 10 wait -> mary waits, her login runs; 400 wait -> { status: 503, error }
   *   after 1 second
   * returns the answer of the function, or { status: 503, error }
   */
  run: async (queue, priority, fn) => {
    const isMedium = priority === Constants.Priority.Medium;

    // too many wait
    const turnsBefore = Private.getTurnsBefore(queue);
    if (isMedium && turnsBefore >= Private.getMaxTurnsBefore(queue)) {
      await CommonUtils.sleep(queue.refuseDelay);
      return Private.notRun(`Too many wait: ${turnsBefore}`);
    }

    const startTime = CommonUtils.getStartTime();
    await Private.waitTurn(queue, priority);

    try {
      // the turn came too late
      const waited = CommonUtils.getDuration(startTime);
      if (isMedium && waited > queue.maxWait) {
        return Private.notRun(`The turn came after ${waited} ms`);
      }

      return await fn();
    } finally {
      Private.endTurn(queue);
    }
  },
};

module.exports = { ...Public, Constants };
