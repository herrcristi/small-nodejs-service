/**
 * Jobs service
 *
 * a job follows a work done by another service, its caller: the caller creates the job with its inner jobs, does the
 * work, and tells the progress of the inner jobs. The jobs service does no work itself
 * example: a work in two parts, the students (a quarter of it) and the groups
 *   const job = {
 *     jobType: 'resync',
 *     titleID: 'jobs.resync',
 *     innerJobs: [
 *       { titleID: 'jobs.resync.students', parentQuota: 25 },
 *       { titleID: 'jobs.resync.groups', parentQuota: 75 },
 *     ],
 *   };
 *   const r = await JobsRest.post(job, _ctx);
 *   const [students, groups] = r.value.innerJobs;
 *   await JobsRest.put(students.id, { percentage: 40 }, _ctx);     // the job: 10, in progress
 *   await JobsRest.put(students.id, { state: 'success' }, _ctx);   // the job: 25, in progress
 *   await JobsRest.put(groups.id, { state: 'success' }, _ctx);     // the job: 100, success
 *
 * A CALLER MUST STOP WHEN ITS JOB IS CANCELLED: an admin can cancel a job in the UI at any time, and nothing calls the
 * caller; it finds out from the answer of its next update, 410. So a caller
 * - does its work in small steps, and updates its inner job before each one (at least once a minute: a job without
 *   activity for 5 minutes is cancelled too)
 * - at a 410 stops its work at once: no other step, no other update of the job. What it did stays done
 * - after any other answer goes on with its work. A progress that is the same or smaller is not an error (200, it changes
 *   nothing); an error (409: another end of a job that has ended) is only of the job, and the next update tells
 * example: the students, 1000 at a time
 *   for (const [index, ids] of chunks.entries()) {
 *     const percentage = (index * 100) / chunks.length;
 *     const params = { done: index * 1000 };
 *     const r = await JobsRest.put(students.id, { percentage, messageID: 'jobs.resync.students.done', params }, _ctx);
 *     if (r.status === 410) {
 *       return; // the job was cancelled: stop
 *     }
 *     await updateStudents(ids, _ctx); // the step
 *   }
 *   await JobsRest.put(students.id, { state: 'success' }, _ctx);
 *
 * a work that a service does for another one, that waits for its end: JobsUtils (base-service.jobs.utils.js) does these
 * updates; it stops the work also at a 409, because the service that waits has ended the job
 */
const RestCommsUtils = require('../../core/utils/rest-communications.utils.js');

const JobsConstants = require('../jobs/jobs.constants.js');

const Public = {
  /**
   * get all: the jobs, without their inner jobs
   * queryParams
   */
  getAll: async (queryParams, _ctx) => {
    return await RestCommsUtils.getAll(JobsConstants.ServiceName, queryParams, _ctx);
  },

  /**
   * get one: a job with its inner jobs
   */
  getOne: async (objID, projection, _ctx) => {
    return await RestCommsUtils.getOne(JobsConstants.ServiceName, objID, projection, _ctx);
  },

  /**
   * post (is internal)
   * objInfo: { jobType, titleID, messageID?, params?, isInternal?, id?, innerJobs: [inner job] }
   *   isInternal: a work between two services, that is not shown on the Jobs page
   *   id: only of an internal job that is tried again and again: the new job replaces the one of the last try
   *   inner job: { titleID, messageID?, params?, parentQuota?, innerJobs? } parentQuota: the part of its parent that it is,
   *   in percents (100 in all, or none has it: equal parts)
   *   titleID, messageID: texts of src/translations (or the texts themselves), with the values of params in them
   * the user of the job (who created it) is the one of _ctx, or the system; it is not given in objInfo
   * returns { status, value: the job with its inner jobs (their ids) } or { status, error }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(JobsConstants.ServiceNameInternal, objInfo, _ctx);
  },

  /**
   * put (is internal): any of the fields of a job or of an inner job
   * objID: the id of an inner job, or of the job (its texts, or its end: cancelled, failed)
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
   * returns { status, value: { id, jobID, state, percentage } } or { status, error }: 410 when it was cancelled, the
   *   caller stops its work (see the top of the file); 409 when it has ended otherwise
   */
  put: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(JobsConstants.ServiceNameInternal, objID, objInfo, _ctx);
  },

  /**
   * patch (is internal): the same change as put
   * patchInfo: { set: { state?, percentage?, titleID?, messageID?, params? } }
   */
  patch: async (objID, patchInfo, _ctx) => {
    return await RestCommsUtils.patch(JobsConstants.ServiceNameInternal, objID, patchInfo, _ctx);
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(JobsConstants.ServiceNameInternal, notification, _ctx);
  },

  /**
   * resync (is internal): not called for now, the jobs have no references to update; the jobs service has no resync
   * function and no route for it yet
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the job of the work, before the work, or { status, error }
   */
  resync: async (resyncInfo, _ctx) => {
    return await RestCommsUtils.resync(JobsConstants.ServiceNameInternal, resyncInfo, _ctx);
  },
};

module.exports = { ...Public, Constants: JobsConstants };
