/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

// the states of a job and of an inner job, in their order: a job never goes back to an earlier one
const State = {
  NotStarted: 'notstarted',
  Started: 'started', // optional: a job can go directly in progress
  InProgress: 'inprogress',

  // the end of a job: one of these, it does not change anymore
  Success: 'success',
  Cancelled: 'cancelled',
  Failed: 'failed',
};

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/jobs`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/jobs`,

  // service name
  ServiceName: 'jobs',
  ServiceNameInternal: 'jobs-internal',
  InnerJobsName: 'jobs-inner', // the inner jobs have their own collection for each school: jobs-inner_<school id>

  // type
  Type: 'job',
  InnerJobType: 'inner-job',

  State,

  // the states of a job that did not end
  NotEndedStates: [State.NotStarted, State.Started, State.InProgress],

  // the user of a job that no logged-in user created (its id and its username are this name): the start of the service, a
  // regular task
  SystemUser: 'system',

  // the most inner jobs of a job, and of an inner job
  MaxInnerJobs: 100,

  // a job without any activity for this long is cancelled when it is read, in ms: its caller has stopped (each update of
  // one of its inner jobs is an activity, also one that changes nothing; an update that comes later, before anybody read
  // the job, goes on with it)
  // it is longer than what the resync service needs to go on with a job whose process has stopped: Lock.Time and
  // Timer.RetryInterval, 8 minutes (ResyncConstants)
  InactivityTimeout: 10 * 60 * 1000,

  // a job that has not started waits for its turn, it can not have any activity: it is cancelled only after this time,
  // in ms (the resync of all the schools can take hours, and its next parts wait)
  NotStartedTimeout: 24 * 60 * 60 * 1000,

  // how long a job and its inner jobs stay in the database after their creation, in seconds (as the sessions: the
  // database removes them, a TTL index)
  ExpiresIn: 30 * 24 * 60 * 60,
  InternalExpiresIn: 24 * 60 * 60, // an internal job: nobody looks at it after its end
};

module.exports = { ...Public };
