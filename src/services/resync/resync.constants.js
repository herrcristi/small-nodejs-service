/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/resync`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/resync`,

  // service name; the failed notifications have their own collection for each school: resync_<school id>
  ServiceName: 'resync',
  ServiceNameInternal: 'resync-internal',

  // the names in the database
  DB: {
    // one collection for all the schools: a record for each school (ResyncSchoolsService), and one for each of its
    // target services (ResyncLocksService)
    GlobalName: 'resync',
  },

  // type (of the target of its events, and of its jobs)
  Type: 'resync',

  // the works on a target service of a school; only one of them at a time (ResyncLocksService)
  Work: {
    Notify: 'notify', // send its saved notifications (ResyncNotificationsService)
    Resync: 'resync', // update all its references (ResyncAllService)
  },

  // the title of the job of the resync of all the schools
  AllSchoolsTitleID: 'jobs.resync.all',

  // the texts of a job at its end: success and failed also for the services that do the work (JobsUtils.finishJob)
  JobMessages: {
    success: 'jobs.resync.changed',
    failed: 'jobs.resync.failed',
    schoolDeleted: 'jobs.resync.school.deleted', // the school was deleted before its turn
  },

  // how many objects or schools at once
  Limits: {
    // a service that changed more objects than this at once does not notify them: a subscriber updates them one by one,
    // about 20 ms for each. The resync service calls the subscribers, that update them together
    // example: a class with 2000 schedules was renamed; the 2000 changed schedules need 40 s when they are notified
    MaxNotifiedObjs: 100,

    // the most ids of one call of a target service: it reads all these objects, then updates its own objects, each one
    // once (with 10 calls of 1000 ids an object that references 10 of them can be written 10 times)
    ChunkSize: 5000,

    // each target service has its own execution queue (ResyncQueueService): the schools of a queue that are done at the
    // same time (each process has its queues), the next ones wait: too many at once would load the target service and
    // the database too much
    MaxRunningQueueEntries: 5,
  },

  // how long a failed notification, or a resync that still fails, is kept, in seconds (a TTL index of the database);
  // the next regular resync of the school updates what it was about
  ExpiresIn: 7 * 24 * 60 * 60,

  // all the times below are in ms

  // all the references of a school are resynced this long after its last resync
  ResyncDelay: 7 * 24 * 60 * 60 * 1000,

  // what is still saved is put in the execution queues at each Interval (notifyAllTargetServices, resyncAllSchools);
  // when something fails, the next time is after RetryInterval, and it is done again then
  Timer: {
    Interval: 60 * 1000,
    RetryInterval: 3 * 60 * 1000,
  },

  // only one process calls a target service of a school at a time: it locks it (ResyncLocksService)
  Lock: {
    // the lock is for this long, and longer at each step; when the process stops in the middle, the lock expires
    // after this time, and the timer of a process does the rest (at most Timer.RetryInterval later); the jobs service
    // cancels a job without activity only after both of them
    Time: 5 * 60 * 1000,

    // the resync of a target service that is locked, because its notifications are sent now, tries again after this
    // time
    RetryInterval: 1000,
  },

  // a target service answers before its work: the resync service reads the job of the work until its end
  JobPoll: {
    // the first read is after Interval, then less and less often, every MaxInterval at most (most works end in less
    // than a second, and a school has one for each of its 6 services)
    Interval: 200,
    MaxInterval: 5 * 1000,

    // when nothing changed in the job for this long the resync service does not wait anymore, and the work is done
    // again later: one step of the work can be long (a renamed school with 1 million users: more than 2 minutes)
    // it is shorter than the one of the jobs service (JobsConstants.InactivityTimeout), that cancels the job: a
    // cancelled resync is not done again
    InactivityTimeout: 5 * 60 * 1000,
  },
};

module.exports = { ...Public };
