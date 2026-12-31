/**
 * Users auth emails service: sends the emails of the accounts (an invitation, a setup link, a reset link)
 *
 * each email is followed by a job, which shows on the Jobs page if it was sent, and who asked it: users-auth is the
 * caller of the job (jobs.rest.js)
 *   job        { jobType: 'email', titleID: 'jobs.email.signup', params: { email: 'jane.smith@testdomain.test' } }
 *     inner job  { titleID: 'jobs.email.send' }
 *
 * - an email asked by an admin of a school (an invitation, a setup link): its job is in the school, its admins see it
 * - an email asked by a portal admin (the first admin of a new school, an admin of another school): its job is in the
 *   Portal School, where the portal admin sees it (a new school has no admin yet that could see a failure)
 * - an email without a school (the reset of a password, a public form): its job is in the Portal School too, only the
 *   portal admins see it (the admins of a school do not see who forgot a password)
 * - the job only shows the work: the email is sent also when the jobs service does not answer
 * - the email is not sent when its job was cancelled before
 */
const EventsRest = require('../rest/events.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const UsersRest = require('../rest/users.rest.js');
const UsersAuthConstants = require('./users-auth.constants.js');

const { State } = JobsRest.Constants;

const Private = {
  /**
   * the context of the calls of the job: its school and its user
   * _ctx.roles: the roles of the user in the school of its request (portal-admin: in the Portal School); they stay in the
   *   context when a portal admin invites into another school (users-auth.signup.service.js)
   * example: { tenantID: 'school1', roles: ['admin'], ... } (an invitation) -> the same
   * example: { tenantID: 'school1', roles: ['portal-admin'], ... } (the first admin of school1) -> { tenantID: <the
   *   Portal School>, ... }
   * example: { } (the reset of a password: no school, nobody logged in) -> { tenantID: <the Portal School>,
   *   userID: 'anonymous', username: 'anonymous' } (the user of its event too)
   */
  getJobCtx: (_ctx) => {
    const isPortalAdmin = _ctx.roles?.includes(UsersRest.Constants.Roles.PortalAdmin);
    if (_ctx.tenantID && !isPortalAdmin) {
      return _ctx;
    }

    const jobCtx = { ..._ctx, tenantID: SchoolsRest.getPortalSchoolID() };
    if (!jobCtx.userID) {
      jobCtx.userID = EventsRest.Constants.NoLoginUsers.Anonymous;
      jobCtx.username = EventsRest.Constants.NoLoginUsers.Anonymous;
    }

    return jobCtx;
  },

  /**
   * create the job of an email, not started
   * emailType: 'invite', 'signup' (the setup link) or 'reset-password'
   * returns { id, innerJobID }, or null when it could not be created (logged: the email is sent without a job)
   */
  postJob: async (username, emailType, _ctx) => {
    const job = {
      jobType: UsersAuthConstants.EmailJobType,
      titleID: `jobs.email.${emailType}`,
      params: { email: username },
      innerJobs: [{ titleID: 'jobs.email.send' }],
    };

    try {
      const r = await JobsRest.post(job, _ctx);
      if (r.error) {
        console.log(`\n${UsersAuthConstants.ServiceName}: no job for the email: ${r.error.message}`);
        return null;
      }
      const [innerJob] = r.value.innerJobs;
      return { id: r.value.id, innerJobID: innerJob.id };
    } catch (e) {
      console.log(`\n${UsersAuthConstants.ServiceName}: no job for the email: ${e.stack}`);
      return null;
    }
  },

  /**
   * update a job or an inner job; a failure is only logged (the job only shows the work)
   * objInfo: { state, messageID? }
   * returns true when the job was cancelled: the work stops
   */
  putJob: async (objID, objInfo, _ctx) => {
    try {
      const r = await JobsRest.put(objID, objInfo, _ctx);
      if (r.error) {
        console.log(`\n${UsersAuthConstants.ServiceName}: the job ${objID} was not updated: ${r.error.message}`);
      }

      return r.status === 410;
    } catch (e) {
      console.log(`\n${UsersAuthConstants.ServiceName}: the job ${objID} was not updated: ${e.stack}`);
      return false;
    }
  },

  /**
   * the end of the job of an email
   * r: the result of the email, { status, value } or { status, error }
   */
  endJob: async (job, r, _ctx) => {
    if (r.error) {
      // on the job, so its message is in the list; its inner job ends with it
      await Private.putJob(job.id, { state: State.Failed, messageID: 'jobs.email.notsent' }, _ctx);
      return;
    }

    // the job ends with its inner job
    await Private.putJob(job.innerJobID, { state: State.Success, messageID: 'jobs.email.sent' }, _ctx);
  },

  /**
   * send an email with the provider; what it throws is a failure too (nobody waits for the email)
   */
  sendEmail: async (sendEmail, config, username, args, _ctx) => {
    try {
      return await sendEmail(config, username, args, _ctx);
    } catch (e) {
      console.log(`\n${UsersAuthConstants.ServiceName}: failed to send the email: ${e.stack}`);
      return { status: 500, error: { message: 'Failed to send the email', error: e } };
    }
  },
};

const Public = {
  /**
   * send an email, followed by a job; the callers do not wait for it (it never throws)
   * sendEmail: the function of the provider (local, firebase)
   * config: { serviceName }
   * args: { emailType, language, token?, resetType? } of the function of the provider; the token is never in the job
   * returns { status, value } or { status, error }: 410 when its job was cancelled, the email is not sent
   */
  send: async (sendEmail, config, username, args, _ctx) => {
    // no job: only the email
    const jobCtx = Private.getJobCtx(_ctx);
    const job = await Private.postJob(username, args.emailType, jobCtx);
    if (!job) {
      return await Private.sendEmail(sendEmail, config, username, args, _ctx);
    }

    // the update before the step: the email is not sent when the job was cancelled
    const cancelled = await Private.putJob(job.innerJobID, { state: State.Started }, jobCtx);
    if (cancelled) {
      const msg = `The email is not sent: its job ${job.id} was cancelled`;
      console.log(`\n${UsersAuthConstants.ServiceName}: ${msg}`);
      return { status: 410, error: { message: msg, error: new Error(msg) } };
    }

    // the step, then the end
    const r = await Private.sendEmail(sendEmail, config, username, args, _ctx);
    await Private.endJob(job, r, jobCtx);
    return r;
  },
};

module.exports = { ...Public };
