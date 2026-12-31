/**
 * Base service jobs utils: the job of a long work that a service does for another one
 *
 * a call between services has 30 s, so a longer work can not be done inside the call: the work has a job, and the
 * service that asked for the work reads this job until its end
 * example: another service asks the students service to update its students
 * 1. the other service creates the job J1, and calls the students service with its id
 * 2. the students service starts J1 (startJob), and answers the call
 * 3. the students service updates the first 1000 students, then J1 (updateJob), then the next 1000 students, ...
 * 4. the students service finishes J1 (finishJob), with the count of the changed students
 *
 * J1 can end before the work: an admin cancelled it, or the other service ended it, because it does not wait anymore.
 * The students service finds it out at its next update of J1, and stops; the students that were already updated stay
 * updated
 *
 * updateJob is called after each step, but it updates J1 only every 2 seconds: a work can have hundreds of short steps
 *
 * the code of the students service, after the call was answered (job: the value of startJob)
 *   const r = await updateStudents(job, _ctx);
 *   await JobsUtils.finishJob(job, r);
 * and in updateStudents, after each 1000 students:
 *   const rJob = await JobsUtils.updateJob(job, percentage);
 *   if (rJob.error) {
 *     return rJob; // the job has ended: no other step
 *   }
 */

const Constants = {
  // the answers of the jobs service for a job that has ended: 409 it has failed or succeeded, 410 it was cancelled
  EndedStatuses: [409, 410],

  // the status that a work gets when its job has ended (updateJob): it stops
  EndedStatus: 410,

  // the most percents of a job whose work still runs: 100 is only for the end
  MaxPercentage: 99,

  // a job that was updated less than this time ago is not updated again (ms)
  UpdateInterval: 2000,
};

const Private = {
  /**
   * change the job, in the jobs service
   * job: the value of startJob
   * jobInfo: the change, { state?, percentage?, messageID?, params? }
   * returns { status, value } or { status, error }; it never throws
   */
  put: async (job, jobInfo) => {
    let r = null;
    try {
      r = await job.config.service.put(job.id, jobInfo, job._ctx);
    } catch (e) {
      // the jobs service is in the same process and it has thrown: a failure like the others
      r = { status: 500, error: { message: e.message, error: e } };
    }

    if (r.error) {
      console.log(`\nThe job ${job.id} was not updated: ${r.status} ${r.error.message}`);
    }

    // also after a failure: a jobs service that does not answer is not called at each step
    job.updateTime = performance.now();

    return r;
  },
};

const Public = {
  /**
   * start the job, before the work
   * config: { service, messages }
   *   service: the wrapper of the jobs service (JobsRest)
   *   messages: { success, failed } the texts of the job at its end (messageID), success has the param count
   * jobInfo: { id, tenantID } the job, and the school it is in (it can be another one than the school of the work)
   * returns { status, value: job } or { status, error }: the job could not be started, so the work must not be done
   *   (409 or 410: it has already ended, the call arrived too late)
   *   job: { config, id, _ctx, updateTime } for updateJob and finishJob
   */
  startJob: async (config, jobInfo, _ctx) => {
    // the calls to the jobs service are made in the school of the job
    const { id, tenantID } = jobInfo;
    const job = { config, id, _ctx: { ..._ctx, tenantID }, updateTime: null };

    // refused when the job has already ended
    const { State } = config.service.Constants;
    const r = await Private.put(job, { state: State.Started });
    return r.error ? r : { status: 200, value: job };
  },

  /**
   * update the job, after each step of the work (at least once a minute: a job without activity is cancelled)
   * a job that was updated less than 2 seconds ago is not updated again, so a cancelled job stops its work after
   *   at most 2 seconds and the step in progress
   * job: the value of startJob
   * percentage: how much of the work is done, from 0 to 100; null when it is not known (the job keeps the one it has)
   * returns { status, value: true } when the work goes on, or { status: 410, error } when the job has ended: the work
   *   stops
   */
  updateJob: async (job, percentage = null) => {
    const { State } = job.config.service.Constants;

    // it was updated less than 2 seconds ago: the work goes on
    if (performance.now() - job.updateTime < Constants.UpdateInterval) {
      return { status: 200, value: true };
    }

    // the progress of the work, or only that it goes on (the job keeps its percentage)
    const isKnown = percentage !== null;
    const jobInfo = isKnown
      ? { percentage: Math.min(percentage, Constants.MaxPercentage) }
      : { state: State.InProgress };
    const r = await Private.put(job, jobInfo);

    // it was cancelled, or nobody waits for it anymore
    if (Constants.EndedStatuses.includes(r.status)) {
      return { status: Constants.EndedStatus, error: r.error };
    }

    // also when the jobs service did not answer: it is not a reason to stop the work
    return { status: 200, value: true };
  },

  /**
   * finish the job, after the work
   * job: the value of startJob
   * result: what the work returned, { status, value: count of the changed objects } or { status, error }
   */
  finishJob: async (job, result) => {
    const { service, messages } = job.config;
    const { State } = service.Constants;

    // the work failed, or it was stopped by updateJob (then the job has already ended, and this changes nothing)
    if (result.error) {
      console.log(`\nThe work of the job ${job.id} has stopped: ${result.status} ${result.error.message}`);
      await Private.put(job, { state: State.Failed, messageID: messages.failed, params: {} });
      return;
    }

    // example of the text: '25 objects were changed'
    console.log(`\nThe work of the job ${job.id} is done: ${result.value} objects were changed`);
    await Private.put(job, { state: State.Success, messageID: messages.success, params: { count: result.value } });
  },
};

module.exports = { ...Public, Constants };
