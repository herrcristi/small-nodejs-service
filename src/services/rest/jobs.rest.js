/**
 * Jobs service
 *
 * a job follows a work done by another service, its caller: the caller creates the job with its inner jobs, does the
 * work, and tells the progress of the inner jobs. The jobs service does no work itself
 * example: a work in two parts, the students (a quarter of it) and the groups
 *   const r = await JobsRest.post({ name: 'resync', innerJobs: [{ name: 'students', quota: 25 }, { name: 'groups', quota: 75 }] }, _ctx);
 *   const [students, groups] = r.value.innerJobs;
 *   await JobsRest.putProgress(students.id, { percentage: 40 }, _ctx);     // the job: 10, in progress
 *   await JobsRest.putProgress(students.id, { state: 'success' }, _ctx);   // the job: 25, in progress
 *   await JobsRest.putProgress(groups.id, { state: 'success' }, _ctx);     // the job: 100, success
 * a 409 of putProgress: the inner job has ended (somebody cancelled the job), the caller stops its work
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
   * objInfo: { name, innerJobs: [{ name, quota?, innerJobs?: [{ name, quota? }] }] }
   * returns { status, value: the job with its inner jobs (their ids) } or { status, error }
   */
  post: async (objInfo, _ctx) => {
    return await RestCommsUtils.post(JobsConstants.ServiceNameInternal, objInfo, _ctx);
  },

  /**
   * put the progress of an inner job (is internal)
   * objID: the id of the inner job
   * objInfo: { state?, percentage? }
   * returns { status, value: { id, jobID, state, percentage } } or { status, error }
   */
  putProgress: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(JobsConstants.ServiceNameInternal, objID, objInfo, _ctx, 'progress');
  },

  /**
   * end a job before its inner jobs end (is internal)
   * objID: the id of the job
   * objInfo: { state } cancelled or failed
   * returns { status, value: { id, state } } or { status, error }
   */
  putState: async (objID, objInfo, _ctx) => {
    return await RestCommsUtils.put(JobsConstants.ServiceNameInternal, objID, objInfo, _ctx, 'state');
  },

  /**
   * notification (is internal)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    return await RestCommsUtils.notification(JobsConstants.ServiceNameInternal, notification, _ctx);
  },
};

module.exports = { ...Public, Constants: JobsConstants };
