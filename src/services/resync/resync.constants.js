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
  SchoolsName: 'resync-schools', // the next times of each school (one collection, one record for each school)

  // type (the target of the events: the school whose references are resynced), and the type of the jobs
  Type: 'school',
  JobType: 'resync',

  // the texts of a job at its end, for the services that do the work (JobsUtils.finishJob)
  JobMessages: { success: 'jobs.resync.changed', failed: 'jobs.resync.failed' },

  // the most ids of one call of a target service: it reads all these objects, then updates its own objects, each one
  // once (with 10 calls of 1000 ids an object that references 10 of them can be written 10 times)
  ChunkSize: 5000,

  // how long a failed notification is kept, in seconds (a TTL index of the database); the regular resync of the school
  // updates what it was about
  ExpiresIn: 7 * 24 * 60 * 60,

  // all the times below are in ms

  // the failed notifications: the resync service looks for them every SendInterval; they are sent SendDelay after they
  // were saved (the service that failed has time to start again), and again SendRetryDelay after another failure
  SendInterval: 60 * 1000,
  SendDelay: 60 * 1000,
  SendRetryDelay: 5 * 60 * 1000,

  // the resync of all the references of a school: the resync service looks for the schools every ResyncInterval; a
  // school is done ResyncDelay after its last resync, or ResyncRetryDelay after one that failed
  ResyncInterval: 60 * 60 * 1000,
  ResyncDelay: 7 * 24 * 60 * 60 * 1000,
  ResyncRetryDelay: 24 * 60 * 60 * 1000,

  // a target service answers before its work: the resync service reads the job of the work after PollInterval, then
  // less and less often, every MaxPollInterval at most
  // when nothing changed in the job for InactivityTimeout the resync service does not wait anymore: one step of the
  // work can have a few calls, each one of 30 s at most
  PollInterval: 1000,
  MaxPollInterval: 5 * 1000,
  InactivityTimeout: 2 * 60 * 1000,

  // only one process works on a school at a time: it locks the school for this long, and longer at each step; when the
  // process stops in the middle, the lock expires after this time
  LockTime: 5 * 60 * 1000,
};

module.exports = { ...Public };
