/**
 * Resync queue service: the execution queues, one for each target service
 *
 * what there is to do is saved in the database first, and an entry of a queue is only a signal: a work, and the school.
 * When its turn comes, the work does what is saved at that moment, so many small changes need only a few calls, and
 * nothing is lost when the process stops
 *
 * each target service has its own queue, so the ones that work never wait for one that is stopped, or slow
 * example: the class math of school1 was renamed, and the students service is stopped
 *   the queue of the students:  { work: 'notify', school1 } fails, it is put again by the timer (ResyncService)
 *   the queue of the schedules: { work: 'notify', school1 } is done
 */
const CommonUtils = require('../../core/utils/common.utils.js');

const ResyncAllService = require('./resync.all.service.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncNotificationsService = require('./resync.notifications.service.js');

const Private = {
  /**
   * the queues, by target service: { students: { waitingEntries, runningEntriesCount } }
   * waitingEntries: [{ work, _ctx, promise, resolve }] the first one is the next (put)
   * runningEntriesCount: how many are executed now
   */
  Queues: {},

  /**
   * execute the entries of the queue of a target service, one after the other, until none waits; it never throws
   * MaxRunningQueueEntries of these loops run at the same time, so a long work of a school does not stop the others
   */
  executeQueue: async (targetServiceName) => {
    const queue = Private.Queues[targetServiceName];
    queue.runningEntriesCount++;

    while (queue.waitingEntries.length) {
      const { work, _ctx, resolve } = queue.waitingEntries.shift();

      const r = await Private.executeEntry(work, targetServiceName, _ctx);

      resolve(r);
    }

    queue.runningEntriesCount--;
  },

  /**
   * do the work of an entry; it never throws
   * returns the result of the work: { status, value } or { status, error }
   */
  executeEntry: async (work, targetServiceName, _ctx) => {
    const name = `${work} the ${targetServiceName} of ${_ctx.tenantID}`;
    let r = null;

    try {
      if (work === ResyncConstants.Work.Resync) {
        r = await ResyncAllService.resyncTargetService(targetServiceName, _ctx);
      } else {
        r = await ResyncNotificationsService.notifyTargetService(targetServiceName, _ctx);
      }
    } catch (e) {
      // the lock expires after Lock.Time, then it is done again
      console.log(`\n${ResyncConstants.ServiceName}: ${name} failed: ${CommonUtils.getLogError(e)}`);
      return { status: 500, error: { message: e.message, error: e } };
    }

    const result = r.error ? `not done: ${r.status} ${r.error.message}` : 'ended';
    console.log(`\n${ResyncConstants.ServiceName}: ${name}: ${result}`);
    return r;
  },
};

const Public = {
  /**
   * put a work on a target service of a school (the tenant of _ctx) in the queue of the target service, after what
   * there is to do was saved; it is done now, or after the ones that wait before it
   * work: one of ResyncConstants.Work
   *   Notify: ResyncNotificationsService.notifyTargetService, Resync: ResyncAllService.resyncTargetService
   * _ctx: the context of the work
   * returns a promise of the result of the work: { status, value } or { status, error }; it is never rejected
   */
  put: (work, targetServiceName, _ctx) => {
    const queue = (Private.Queues[targetServiceName] ??= { waitingEntries: [], runningEntriesCount: 0 });

    // 1. the same entry waits already: it will also do what was just saved
    // example: 50 changed classes of school1 while the queue of the students is full: one entry for all of them
    const sameEntry = queue.waitingEntries.find((entry) => {
      return entry.work === work && entry._ctx.tenantID === _ctx.tenantID;
    });
    if (sameEntry) {
      return sameEntry.promise;
    }

    // 2. a new one
    const { promise, resolve } = Promise.withResolvers();
    queue.waitingEntries.push({ work, _ctx, promise, resolve });

    // 3. execute it, when there are not too many already
    if (queue.runningEntriesCount < ResyncConstants.Limits.MaxRunningQueueEntries) {
      // who puts the entry can wait for its promise
      /* no await */ Private.executeQueue(targetServiceName);
    }

    return promise;
  },
};

module.exports = { ...Public };
