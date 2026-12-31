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
  GlobalName: 'resync-global', // one collection for all the schools, with one record for each (ResyncSchoolsService)

  // type (of the target of its events, and of its jobs)
  Type: 'resync',

  // the texts of a job at its end, for the services that do the work (JobsUtils.finishJob)
  JobMessages: { success: 'jobs.resync.changed', failed: 'jobs.resync.failed' },

  // the job of the resync of all the schools: its title
  AllSchoolsTitleID: 'jobs.resync.all',

  // the text of a job whose school was deleted before its turn
  SchoolDeletedMessageID: 'jobs.resync.school.deleted',

  // a service that changed more objects than this at once does not notify them: a subscriber updates them one by one,
  // about 20 ms for each. The resync service calls the subscribers, that update them together
  // example: a class with 2000 schedules was renamed; the 2000 changed schedules need 40 s when they are notified
  MaxNotifiedObjs: 100,

  // the most ids of one call of a target service: it reads all these objects, then updates its own objects, each one
  // once (with 10 calls of 1000 ids an object that references 10 of them can be written 10 times)
  ChunkSize: 5000,

  // how long a failed notification, or a resync that still fails, is kept, in seconds (a TTL index of the database);
  // the next regular resync of the school updates what it was about
  ExpiresIn: 7 * 24 * 60 * 60,

  // the schools of the execution queue that are done at the same time (each process has its queue); the next ones wait:
  // too many at once would load the database too much (the resync of all the references of several schools is given to
  // the queue one school after the other, see resyncAllSchools)
  MaxRunningQueueEntries: 10,

  // all the times below are in ms

  // what is still saved is put in the execution queue every minute (notifyAllSchools, resyncAllSchools); when something
  // fails, the next time is in 3 minutes, and it is done again then
  TimerInterval: 60 * 1000,
  TimerRetryInterval: 3 * 60 * 1000,

  // all the references of a school are resynced this long after its last resync
  ResyncDelay: 7 * 24 * 60 * 60 * 1000,

  // a target service answers before its work: the resync service reads the job of the work after PollInterval, then
  // less and less often, every MaxPollInterval at most (most works end in less than a second, and a school has one for
  // each of its 6 services)
  // when nothing changed in the job for InactivityTimeout the resync service does not wait anymore, and the work is done
  // again later: one step of the work can be long (a renamed school with 1 million users: more than 2 minutes)
  // it is shorter than the one of the jobs service (JobsConstants.InactivityTimeout), that cancels the job: a cancelled
  // resync is not done again
  PollInterval: 200,
  MaxPollInterval: 5 * 1000,
  InactivityTimeout: 5 * 60 * 1000,

  // only one process works on a school at a time: it locks the school for this long, and longer at each step; when the
  // process stops in the middle, the lock expires after this time, and the timer of a process does the rest (at most
  // TimerRetryInterval later); the jobs service cancels a job without activity only after both of them
  LockTime: 5 * 60 * 1000,

  // the resync of a school that is locked, because its notifications are done now, tries again after this time
  LockRetryInterval: 1000,
};

module.exports = { ...Public };
