const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const EmailsUtils = require('../../../core/utils/emails.utils.js');
const DBMgr = require('../../../core/utils/database-manager.utils.js');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthSetupService = require('../../../services/users-auth/users-auth.setup.service.js');
const SchoolsSetupService = require('../../../services/schools/schools.setup.service.js');
const UsersService = require('../../../services/users/users.service.js');
const SchoolsService = require('../../../services/schools/schools.service.js');
const SchoolsConstants = require('../../../services/schools/schools.constants.js');
const UsersConstants = require('../../../services/users/users.constants.js');
const StudentsConstants = require('../../../services/students/students.constants.js');
const ProfessorsConstants = require('../../../services/professors/professors.constants.js');
const AdminsConstants = require('../../../services/admins/admins.constants.js');
const ClassesConstants = require('../../../services/classes/classes.constants.js');
const EventsConstants = require('../../../services/events/events.constants.js');
const JobsConstants = require('../../../services/jobs/jobs.constants.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');

const EventsDatabase = require('../../../services/events/events.database.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const SchoolsDatabase = require('../../../services/schools/schools.database.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const UsersAuthDatabase = require('../../../services/users-auth/users-local-auth.database.js');
const UsersAuthSessionsDatabase = require('../../../services/users-auth/users-auth.sessions.database.js');
const AdminsDatabase = require('../../../services/admins/admins.database.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const ProfessorsDatabase = require('../../../services/professors/professors.database.js');
const ClassesDatabase = require('../../../services/classes/classes.database.js');
const LocationsDatabase = require('../../../services/locations/locations.database.js');
const GroupsDatabase = require('../../../services/groups/groups.database.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');

/**
 * the flows of the accounts through the API, with the database: the first portal admin, login, the validation of the
 * requests, logout, signup of a school, invite, the remove of a role and the role given again, the delete of an
 * account and its invitation again, the setting of the removed members, the expiry of the invitations
 * only the emails are captured (their links are followed); the sessions, the tokens and the notifications are real
 */
describe('Users Auth Functional', function () {
  const _ctx = { reqID: 'Test-Users-Auth', lang: 'en' };
  const portalID = () => process.env.SMALL_API_PORTAL_SCHOOL_ID;
  const Password = 'Garden#Path42';
  const AuthPath = UsersAuthConstants.ApiPath;

  // the people of the flows
  const portalAdminEmail = 'portal.admin@testdomain.test';
  const schoolAdminEmail = 'sarah.wilson@testdomain.test';
  const studentEmail = 'jane.smith@testdomain.test';
  const otherStudentEmail = 'john.brown@testdomain.test';
  const professorEmail = 'david.miller@testdomain.test';

  // the emails sent: { to, subject, body, token } token: of its setup / reset link (null: it has none)
  let mails = [];

  /**
   * a request to the API, with the session cookie and the school (x-tenant-id) when given
   */
  const api = async (method, url, { cookie, tenant, body, headers } = {}) => {
    let request = supertest(TestConstants.WebServer)[method](url).set('Origin', TestConstants.WebServer);
    if (cookie) {
      request = request.set('Cookie', cookie);
    }
    if (tenant) {
      request = request.set('x-tenant-id', tenant);
    }
    for (const name in headers || {}) {
      request = request.set(name, headers[name]);
    }
    if (body) {
      request = request.send(body);
    }
    return await request;
  };

  /**
   * wait until something that is done in the background is seen, at most 5 seconds (the checks after it tell what is
   * missing)
   */
  const waitFor = async (isDone) => {
    for (let i = 0; i < 250; i++) {
      if (await isDone()) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  /**
   * the job of an email of a school, once it ended, with its inner jobs
   */
  const getEmailJob = async (schoolID, email) => {
    const schoolCtx = { ..._ctx, tenantID: schoolID };
    let job;
    await waitFor(async () => {
      const r = await JobsRest.getAll('', schoolCtx);
      job = r.value.find((item) => item.params.email === email);
      return job && !JobsConstants.NotEndedStates.includes(job.state);
    });
    chai.expect(job, `the job of the email to ${email}`).to.exist;
    return (await JobsRest.getOne(job.id, null, schoolCtx)).value;
  };

  /**
   * the token of the setup / reset link of an email (/setup-account#token=... or /reset-password#token=...), or null
   */
  const getLinkToken = (body) => {
    // the link is in the html of the email: its & is written &amp;
    const match = /\/(?:setup-account|reset-password)#token=([^"'<\s&]+)/.exec(body);
    return match ? decodeURIComponent(match[1]) : null;
  };

  /**
   * the token of the link sent to an email, each link once: the emails are sent without waiting for them (after their job
   * is started), so a link that was used by the test before is not the one that it waits for
   */
  const linkToken = async (email) => {
    const getMail = () => mails.findLast((item) => item.to === email && item.token && !item.used);
    await waitFor(getMail);
    const mail = getMail();
    chai.expect(mail, `an email with a link to ${email}`).to.exist;
    mail.used = true;
    return mail.token;
  };

  // the versions of the agreements, as a person accepts them (all the checkboxes)
  const agreements = Object.fromEntries(
    Object.entries(UsersConstants.Agreements).map(([name, agreement]) => [name, agreement.version])
  );

  /**
   * the person sets up its account with the link of its invitation: its first password, its profile (its name) and
   * the agreements it accepted
   */
  const setPassword = async (email) => {
    const token = await linkToken(email);
    const r = await api('put', `${AuthPath}/setup-token/account`, {
      headers: { 'x-setup-token': token },
      body: { password: Password, profile: { name: email.split('@')[0] }, agreements },
    });
    chai.expect(r.status, `set up the account of ${email}`).to.equal(200);
  };

  /**
   * login: the answer and the session cookie
   */
  const login = async (email, password = Password) => {
    const r = await api('post', `${AuthPath}/login`, { body: { username: email, password } });
    const setCookie = (r.headers['set-cookie'] || []).find((item) => item.startsWith(UsersAuthConstants.AuthToken));
    const cookie = setCookie?.split(';')[0];
    return { r, cookie };
  };

  /**
   * the first portal admin: the portal school, the bootstrap invites the configured email, the password, the login
   */
  const startPortal = async () => {
    await SchoolsSetupService.init();
    process.env.SMALL_API_PORTAL_ADMIN_EMAIL = portalAdminEmail;
    await UsersAuthSetupService.init();
    delete process.env.SMALL_API_PORTAL_ADMIN_EMAIL;
    await setPassword(portalAdminEmail);
    const { r, cookie } = await login(portalAdminEmail);
    chai.expect(r.status, 'login of the portal admin').to.equal(200);
    return cookie;
  };

  /**
   * a school signed up by the portal admin, and its first admin logged in: { schoolID, adminCookie }
   */
  const startSchool = async (portalCookie) => {
    const body = { email: schoolAdminEmail, school: { name: 'North High School', description: 'North campus' } };
    const rSignup = await api('post', `${AuthPath}/signup`, { cookie: portalCookie, tenant: portalID(), body });
    chai.expect(rSignup.status, 'signup').to.equal(201);
    const rSchools = await api('get', `${SchoolsConstants.ApiPath}?name=${encodeURIComponent('North High School')}`, {
      cookie: portalCookie,
      tenant: portalID(),
    });
    const schoolID = rSchools.body.data[0].id;

    await setPassword(schoolAdminEmail);
    const { cookie } = await login(schoolAdminEmail);
    return { schoolID, adminCookie: cookie };
  };

  /**
   * an invite into the school, then the person sets its password and logs in: its cookie
   */
  const joinSchool = async (adminCookie, schoolID, email, role) => {
    const body = { email, school: { role } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body });
    chai.expect(rInvite.status, `invite ${email}`).to.equal(200);
    await setPassword(email);
    const { cookie } = await login(email);
    return cookie;
  };

  /**
   * the record of a person in a list of the school (students, professors, admins), as its admin sees it
   */
  const recordOf = async (apiPath, adminCookie, schoolID, email) => {
    const r = await api('get', `${apiPath}?limit=100`, { cookie: adminCookie, tenant: schoolID });
    chai.expect(r.status, `list ${apiPath}`).to.equal(200);
    return r.body.data.find((item) => item.user?.email === email);
  };

  /**
   * remove everything the flows wrote: the collections of every school, the schools, the users, the logins, the
   * sessions and the events
   */
  const cleanup = async () => {
    const schools = await (await SchoolsDatabase.collection(_ctx)).find({}).toArray();
    for (const school of schools) {
      const schoolCtx = { ..._ctx, tenantID: school.id };
      for (const database of [
        EventsDatabase,
        JobsDatabase,
        AdminsDatabase,
        StudentsDatabase,
        ProfessorsDatabase,
        ClassesDatabase,
        LocationsDatabase,
        GroupsDatabase,
        SchedulesDatabase,
      ]) {
        await (await database.collection(schoolCtx)).deleteMany();
      }
      await (await JobsDatabase.innerJobsCollection(schoolCtx)).deleteMany();
    }
    for (const database of [SchoolsDatabase, UsersDatabase, UsersAuthDatabase, UsersAuthSessionsDatabase]) {
      await (await database.collection(_ctx)).deleteMany();
    }
    await (await EventsDatabase.collection(_ctx)).deleteMany();
  };

  before(async function () {});

  beforeEach(async function () {
    // a clean database; the emails are captured (and reported as sent)
    await cleanup();
    mails = [];
    sinon.stub(EmailsUtils, 'sendEmail').callsFake(async (to, subject, body) => {
      mails.push({ to, subject, body, token: getLinkToken(body) });
      return { status: 200, value: { messageID: `message-${mails.length}` } };
    });
  });

  afterEach(async function () {
    sinon.restore();
    delete process.env.SMALL_API_PORTAL_ADMIN_EMAIL;
    await cleanup();
  });

  after(async function () {});

  /**
   * login, the validation of every request by its session, logout
   */
  it('should log in, validate the requests of the session and log out', async () => {
    // the first portal admin (the bootstrap invited it, it set its password)
    const cookie = await startPortal();

    // check: the session works (me, and a route of the portal school)
    const rMe = await api('get', `${AuthPath}/me`, { cookie });
    chai.expect(rMe.status).to.equal(200);
    chai.expect(rMe.body.schools.map((school) => school.id)).to.deep.equal([portalID()]);
    const rSchools = await api('get', SchoolsConstants.ApiPath, { cookie, tenant: portalID() });
    chai.expect(rSchools.status).to.equal(200);

    // check: refused without the session, or with a school that is not its own
    chai.expect((await api('get', SchoolsConstants.ApiPath, { tenant: portalID() })).status).to.equal(401);
    const otherSchool = TestConstants.Schools[0].id;
    // a school that is not its own: a refusal of the school (403, the session goes on), not of the session
    chai.expect((await api('get', ClassesConstants.ApiPath, { cookie, tenant: otherSchool })).status).to.equal(403);

    // case: a wrong password
    const rWrong = await login(portalAdminEmail, 'Wrong#Pass99');
    chai.expect(rWrong.r.status).to.equal(401);
    chai.expect(rWrong.cookie).to.equal(undefined);

    // call: logout
    const rLogout = await api('post', `${AuthPath}/logout`, { cookie });
    chai.expect(rLogout.status).to.equal(200);

    // check: the session is ended
    chai.expect((await api('get', `${AuthPath}/me`, { cookie })).status).to.equal(401);
    chai.expect((await api('get', SchoolsConstants.ApiPath, { cookie, tenant: portalID() })).status).to.equal(401);
  }).timeout(30000);

  /**
   * a forgotten password: the emailed link sets a new one once, and ends the sessions of the account; an unknown email
   * gets the same answer, and no email
   */
  it('should reset a forgotten password with the emailed link', async () => {
    // a portal admin with a session
    const cookie = await startPortal();
    mails = [];

    // call: a reset for an email without an account: the same answer, no email
    const rUnknown = await api('post', `${AuthPath}/reset-password`, { body: { username: 'nobody@testdomain.test' } });
    chai.expect(rUnknown.status).to.equal(200);

    // call: a reset of the account
    const rReset = await api('post', `${AuthPath}/reset-password`, { body: { username: portalAdminEmail } });
    chai.expect(rReset.status).to.equal(200);
    const token = await linkToken(portalAdminEmail);
    chai.expect(mails.map((mail) => mail.to)).to.deep.equal([portalAdminEmail]);

    // check: the link is valid
    const linkHeaders = { 'x-reset-token': token };
    const rValid = await api('get', `${AuthPath}/reset-token/validate`, { headers: linkHeaders });
    chai.expect(rValid.status).to.equal(200);

    // call: the new password, with the link
    const newPassword = 'River#Stone73';
    const body = { password: newPassword };
    const rPut = await api('put', `${AuthPath}/reset-token/password`, { headers: linkHeaders, body });
    chai.expect(rPut.status).to.equal(200);

    // check: the session is ended, the old password refused, the new one works
    chai.expect((await api('get', `${AuthPath}/me`, { cookie })).status).to.equal(401);
    chai.expect((await login(portalAdminEmail)).r.status).to.equal(401);
    chai.expect((await login(portalAdminEmail, newPassword)).r.status).to.equal(200);

    // check: the link is used once
    const rAgain = await api('put', `${AuthPath}/reset-token/password`, { headers: linkHeaders, body });
    chai.expect(rAgain.status).to.equal(401);
  }).timeout(30000);

  /**
   * the routes of each role (config.roles.routes.json), with real sessions: every member reads the classes of its
   * school, only its admin changes them and reads the events and the admins, reads and cancels the jobs, and asks for the
   * check of the references of its school (a portal admin: of any school); the routes of the portal are only for the
   * portal admins; the current user is read without a school
   */
  it('should give each role only its routes', async () => {
    // a school with its admin, a professor and a student
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const professorCookie = await joinSchool(adminCookie, schoolID, professorEmail, 'professor');
    const studentCookie = await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const members = { admin: adminCookie, professor: professorCookie, student: studentCookie };
    const inSchool = (cookie) => ({ cookie, tenant: schoolID });

    // check: every member reads the classes of its school, and itself without a school
    for (const [role, cookie] of Object.entries(members)) {
      chai.expect((await api('get', ClassesConstants.ApiPath, inSchool(cookie))).status, role).to.equal(200);
      chai.expect((await api('get', `${AuthPath}/me`, { cookie })).status, role).to.equal(200);
    }

    // check: only the admin adds a class, reads the events, the admins and the jobs, cancels a job
    const refused = [403, 403, 403, 403, 403];
    const expected = { admin: [201, 200, 200, 200, 404], professor: refused, student: refused };
    for (const [role, cookie] of Object.entries(members)) {
      const body = { name: `Math of the ${role}` };
      const rPost = await api('post', ClassesConstants.ApiPath, { ...inSchool(cookie), body });
      const rEvents = await api('get', EventsConstants.ApiPath, inSchool(cookie));
      const rAdmins = await api('get', AdminsConstants.ApiPath, inSchool(cookie));
      const rJobs = await api('get', JobsConstants.ApiPath, inSchool(cookie));
      const cancel = { ...inSchool(cookie), body: { state: 'cancelled' } };
      const rCancel = await api('put', `${JobsConstants.ApiPath}/unknown/state`, cancel); // 404: allowed, no such job
      const statuses = [rPost.status, rEvents.status, rAdmins.status, rJobs.status, rCancel.status];
      chai.expect(statuses, role).to.deep.equal(expected[role]);
    }

    // check: the portal admin reads and cancels the jobs of the portal school (404: allowed, no such job)
    const inPortal = { cookie: portalCookie, tenant: portalID() };
    chai.expect((await api('get', JobsConstants.ApiPath, inPortal)).status).to.equal(200);
    for (const [method, body] of [
      ['put', { state: 'cancelled' }],
      ['patch', { set: { state: 'cancelled' } }],
    ]) {
      const rCancel = await api(method, `${JobsConstants.ApiPath}/unknown/state`, { ...inPortal, body });
      chai.expect(rCancel.status, method).to.equal(404);
    }

    // check: the resync, of a school or of all the schools, only for a portal admin (not for the admin of the school)
    const resync = async (cookie, tenant, id) =>
      (await api('post', `${ResyncConstants.ApiPath}${id ? `/${id}` : ''}`, { cookie, tenant })).status;
    for (const cookie of [adminCookie, professorCookie, studentCookie]) {
      for (const tenant of [schoolID, portalID()]) {
        for (const id of [schoolID, portalID(), '']) {
          chai.expect(await resync(cookie, tenant, id), `${tenant} ${id}`).to.equal(403);
        }
      }
    }
    chai.expect(await resync(portalCookie, schoolID, schoolID)).to.equal(403); // only in the Portal School
    chai.expect(await resync(portalCookie, portalID(), 'unknown')).to.equal(404); // allowed, no such school
    chai.expect(await resync(portalCookie, portalID(), schoolID)).to.equal(202);
    chai.expect(await resync(portalCookie, portalID(), '')).to.equal(202);

    // check: the schools (a route of the portal) only for the portal admin, in the portal school
    const rPortal = await api('get', SchoolsConstants.ApiPath, { cookie: portalCookie, tenant: portalID() });
    chai.expect(rPortal.status).to.equal(200);
    chai.expect((await api('get', SchoolsConstants.ApiPath, inSchool(adminCookie))).status).to.equal(403);
    const rAdminInPortal = await api('get', SchoolsConstants.ApiPath, { cookie: adminCookie, tenant: portalID() });
    chai.expect(rAdminInPortal.status).to.equal(403);
  }).timeout(30000);

  /**
   * signup: the school is pending until its first admin logs in, the admin sets its password with the link
   */
  it('should sign up a school that its first admin activates at the first login', async () => {
    // the portal admin signs up the school
    const portalCookie = await startPortal();
    const body = { email: schoolAdminEmail, school: { name: 'North High School', description: 'North campus' } };
    const rSignup = await api('post', `${AuthPath}/signup`, { cookie: portalCookie, tenant: portalID(), body });

    // check: created, the setup email sent, the school pending
    chai.expect(rSignup.status).to.equal(201);
    const query = `${SchoolsConstants.ApiPath}?name=${encodeURIComponent('North High School')}`;
    let rSchools = await api('get', query, { cookie: portalCookie, tenant: portalID() });
    const school = rSchools.body.data[0];
    chai.expect(school.status).to.equal('pending');

    // call: the first admin sets its password and logs in
    await setPassword(schoolAdminEmail);
    const { r, cookie } = await login(schoolAdminEmail);

    // check: the school is active, the admin is a member and an active admin
    chai.expect(r.status).to.equal(200);
    chai.expect(r.body.schools[0]).to.include({ id: school.id, status: 'active' });
    rSchools = await api('get', query, { cookie: portalCookie, tenant: portalID() });
    chai.expect(rSchools.body.data[0].status).to.equal('active');
    const admin = await recordOf(AdminsConstants.ApiPath, cookie, school.id, schoolAdminEmail);
    chai.expect(admin.user.status).to.equal('active');
  }).timeout(30000);

  /**
   * invite: a new member is pending until it sets its password and logs in
   */
  it('should invite a member that joins with the setup link', async () => {
    // a school with its admin
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);

    // call: the admin invites a student
    const body = { email: studentEmail, school: { role: 'student' } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body });

    // check: the setup email, the student pending
    chai.expect(rInvite.status).to.equal(200);
    let student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.user.status).to.equal('pending');

    // call: the student sets its password and logs in
    await setPassword(studentEmail);
    const { r, cookie } = await login(studentEmail);

    // check: active, a member of the school that reads its classes
    chai.expect(r.status).to.equal(200);
    student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.user.status).to.equal('active');
    const rClasses = await api('get', ClassesConstants.ApiPath, { cookie, tenant: schoolID });
    chai.expect(rClasses.status).to.equal(200);
  }).timeout(30000);

  /**
   * the emails of a school have a job, that its admins read: who asked the email, and how it ended; the email of a
   * cancelled job is not sent; the jobs of what a portal admin asked and of the reset of a password are in the Portal
   * School, only the portal admins read them
   */
  it('should follow the emails with jobs', async () => {
    // the start invites the portal admin (the system), the portal admin signs up a school, its admin invites a student
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const invite = async (email) => {
      const body = { email, school: { role: 'student' } };
      const r = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body });
      chai.expect(r.status, `invite ${email}`).to.equal(200);
    };
    await invite(studentEmail);

    // check: the job of each email, its user and its end
    const portalJob = await getEmailJob(portalID(), portalAdminEmail);
    chai.expect(portalJob.user).to.deep.equal({ id: 'system', username: 'system' });
    // the first admin of the school, asked by the portal admin: a job of the portal school
    chai.expect((await getEmailJob(portalID(), schoolAdminEmail)).user.username).to.equal(portalAdminEmail);
    const job = await getEmailJob(schoolID, studentEmail);
    chai.expect(job).to.include({ jobType: 'email', state: 'success', percentage: 100 });
    chai.expect(job.user.username).to.equal(schoolAdminEmail);
    chai.expect(job._lang_en.title).to.equal(`Account setup email to '${studentEmail}'`);
    chai.expect(job.innerJobs.map((item) => item._lang_en.message)).to.deep.equal(['Accepted by the mail server']);

    // check: the token of the link is not in the job
    const token = await linkToken(studentEmail);
    chai.expect(JSON.stringify(job)).to.not.include(token);

    // case: the mail server refuses the email; the invite succeeds, the list of the admin shows it
    EmailsUtils.sendEmail.callsFake(async () => ({ status: 500, error: { message: 'Failed to send email' } }));
    await invite(otherStudentEmail);
    const failedJob = await getEmailJob(schoolID, otherStudentEmail);
    chai.expect(failedJob.innerJobs[0].state).to.equal('failed');
    const query = `${JobsConstants.ApiPath}?limit=1&projection=id,state,_lang_en`;
    const rJobs = await api('get', query, { cookie: adminCookie, tenant: schoolID });
    chai.expect(rJobs.body.data[0]).to.include({ id: failedJob.id, state: 'failed' });
    chai.expect(rJobs.body.data[0]._lang_en.message).to.equal('The email could not be sent');

    // case: the mail server refuses the emails asked by the portal admin (the first admin of a new school, which has
    // nobody else to see it, and another admin of a school): the list of the portal admin shows them
    const inPortal = { cookie: portalCookie, tenant: portalID() };
    const firstAdminEmail = 'first.admin@testdomain.test';
    const newSchool = { email: firstAdminEmail, school: { name: 'South High School' } };
    chai.expect((await api('post', `${AuthPath}/signup`, { ...inPortal, body: newSchool })).status).to.equal(201);
    await getEmailJob(portalID(), firstAdminEmail);
    const otherAdminEmail = 'other.admin@testdomain.test';
    const newAdmin = { email: otherAdminEmail, school: { id: schoolID, role: 'admin' } };
    chai.expect((await api('post', `${AuthPath}/invite`, { ...inPortal, body: newAdmin })).status).to.equal(200);
    await getEmailJob(portalID(), otherAdminEmail);
    const failedQuery = `${JobsConstants.ApiPath}?state=failed&projection=id,params,user`;
    const rFailed = await api('get', failedQuery, inPortal);
    const failedEmails = rFailed.body.data.map((item) => item.params.email);
    chai.expect(failedEmails).to.have.members([firstAdminEmail, otherAdminEmail]);
    const failedUsers = rFailed.body.data.map((item) => item.user.username);
    chai.expect(failedUsers).to.deep.equal([portalAdminEmail, portalAdminEmail]);

    // case: the job is cancelled before the email is sent: no email
    EmailsUtils.sendEmail.resetHistory();
    const post = JobsRest.post;
    sinon.stub(JobsRest, 'post').callsFake(async (objInfo, jobCtx) => {
      const r = await post(objInfo, jobCtx);
      await JobsRest.put(r.value.id, { state: 'cancelled' }, jobCtx);
      return r;
    });
    await invite(professorEmail);
    chai.expect((await getEmailJob(schoolID, professorEmail)).state).to.equal('cancelled');
    await new Promise((resolve) => setTimeout(resolve, 100));
    chai.expect(EmailsUtils.sendEmail.callCount).to.equal(0);

    // case: the reset of a password, a public form (its school header is not used): a job of the portal school
    JobsRest.post.restore();
    const body = { username: studentEmail };
    const rReset = await api('post', `${AuthPath}/reset-password`, { tenant: schoolID, body });
    chai.expect(rReset.status).to.equal(200);
    const resetJob = await getEmailJob(portalID(), studentEmail);
    chai.expect(resetJob.user).to.deep.equal({ id: 'anonymous', username: 'anonymous' });
    chai.expect(EmailsUtils.sendEmail.callCount).to.equal(1);

    // check: the portal admin reads the jobs of the portal school, the newest first, and nothing of the school
    const portalQuery = `${JobsConstants.ApiPath}?projection=id,_lang_en`;
    const rPortalJobs = await api('get', portalQuery, { cookie: portalCookie, tenant: portalID() });
    chai
      .expect(rPortalJobs.body.data.map((item) => item._lang_en.title))
      .to.deep.equal([
        `Password reset email to '${studentEmail}'`,
        `Account setup email to '${otherAdminEmail}'`,
        `Account setup email to '${firstAdminEmail}'`,
        `Account setup email to '${schoolAdminEmail}'`,
        `Account setup email to '${portalAdminEmail}'`,
      ]);
    const inSchool = { cookie: portalCookie, tenant: schoolID };
    chai.expect((await api('get', JobsConstants.ApiPath, inSchool)).status).to.equal(403);

    // check: the admin of the school does not see who forgot a password
    const jobPath = `${JobsConstants.ApiPath}/${resetJob.id}`;
    chai.expect((await api('get', jobPath, { cookie: adminCookie, tenant: schoolID })).status).to.equal(404);
    chai.expect((await api('get', jobPath, { cookie: adminCookie, tenant: portalID() })).status).to.equal(403);
    chai.expect((await api('get', jobPath, { cookie: portalCookie, tenant: portalID() })).status).to.equal(200);
  }).timeout(30000);

  /**
   * the agreements: accepted at the setup of the account; an account created before them (no agreements on the user)
   * logs in, but its session can only accept them (and read the current user) until it accepts their current versions
   */
  it('should ask an account created before the agreements to accept them', async () => {
    // a school, its admin, and a student who joined (it accepted the agreements at the setup of its account)
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const body = { email: studentEmail, school: { role: 'student' } };
    chai
      .expect((await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body })).status)
      .to.equal(200);
    await setPassword(studentEmail);
    let { r, cookie } = await login(studentEmail);

    // check: nothing to accept, the versions kept on the user
    chai.expect(r.body.agreementsPending).to.deep.equal([]);
    const users = await UsersDatabase.collection(_ctx);
    const user = await users.findOne({ email: studentEmail });
    for (const name of Object.keys(agreements)) {
      chai.expect(user.agreements[name].version).to.equal(agreements[name]);
    }

    // an account created before the agreements
    await users.updateOne({ email: studentEmail }, { $unset: { agreements: '' } });
    ({ r, cookie } = await login(studentEmail));

    // check: logged in, with the agreements to accept; its other routes are refused until then
    chai.expect(r.status).to.equal(200);
    chai.expect(r.body.agreementsPending).to.deep.equal(Object.keys(agreements));
    const rMe = await api('get', `${AuthPath}/me`, { cookie });
    chai.expect(rMe.status).to.equal(200);
    chai.expect(rMe.body.agreementsPending).to.deep.equal(Object.keys(agreements));
    chai.expect((await api('get', ClassesConstants.ApiPath, { cookie, tenant: schoolID })).status).to.equal(403);

    // the agreements and a document (public), then an older version: refused
    const rDocuments = await api('get', `${UsersConstants.ApiPath}/agreements`);
    chai.expect(rDocuments.status).to.equal(200);
    chai.expect((await api('get', `${UsersConstants.ApiPath}/agreements/eula`)).status).to.equal(200);
    const read = Object.fromEntries(rDocuments.body.data.map((agreement) => [agreement.name, agreement.version]));
    const acceptPath = `${UsersConstants.ApiPath}/${r.body.userID}/agreements`;
    const rOld = await api('post', acceptPath, { cookie, body: { ...read, terms: read.terms - 1 } });
    chai.expect(rOld.status).to.equal(400);

    // case: the agreements of another user (its admin): refused (not its own route)
    const admin = await users.findOne({ email: schoolAdminEmail });
    const rOther = await api('post', `${UsersConstants.ApiPath}/${admin.id}/agreements`, { cookie, body: read });
    chai.expect(rOther.status).to.equal(403);

    // call: accepts the versions it read
    const rAccept = await api('post', acceptPath, { cookie, body: read });

    // check: accepted, the routes of its role work again
    chai.expect(rAccept.status).to.equal(200);
    chai.expect((await api('get', `${AuthPath}/me`, { cookie })).body.agreementsPending).to.deep.equal([]);
    chai.expect((await api('get', ClassesConstants.ApiPath, { cookie, tenant: schoolID })).status).to.equal(200);
    chai.expect((await users.findOne({ email: studentEmail })).agreements.terms.version).to.equal(agreements.terms);
  }).timeout(30000);

  /**
   * the remove of a role keeps the record as a trace (the default setting); the role given again makes it active
   */
  it('should remove a role, keep the trace, and give the role back', async () => {
    // a school, its admin, and a student who joined
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    let studentCookie = await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);

    // call: the admin deletes the student (its role in the school)
    const rDelete = await api('delete', `${StudentsConstants.ApiPath}/${student.id}`, {
      cookie: adminCookie,
      tenant: schoolID,
    });
    chai.expect(rDelete.status).to.equal(200);

    // check: a trace, removed; the user is not a member anymore
    let trace = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(trace.user.status).to.equal('removed');
    const rClasses = await api('get', ClassesConstants.ApiPath, { cookie: studentCookie, tenant: schoolID });
    chai.expect(rClasses.status).to.equal(403); // not a member anymore: the school selection, not the login
    const rLogin = await login(studentEmail);
    chai.expect(rLogin.r.body.schools).to.deep.equal([]);

    // check: without a school it still reads and changes its profile
    studentCookie = rLogin.cookie;
    const ownPath = `${UsersConstants.ApiPath}/${student.id}`;
    chai.expect((await api('get', ownPath, { cookie: studentCookie })).status).to.equal(200);
    const rProfile = await api('put', ownPath, { cookie: studentCookie, body: { name: 'Jane Mary Smith' } });
    chai.expect(rProfile.status).to.equal(200);

    // call: the admin invites it again as a student (an active user: the invitation)
    const body = { email: studentEmail, school: { role: 'student' } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body });
    chai.expect(rInvite.status).to.equal(200);

    // check: the trace is a student again, with the new name, and the school is offered again
    trace = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(trace.user.status).to.equal('active');
    chai.expect(trace.user.name).to.equal('Jane Mary Smith');
    const schoolEvents = await EventsDatabase.collection({ ..._ctx, tenantID: schoolID });
    const restored = await schoolEvents.findOne({ messageID: 'students.restore', 'target.id': student.id });
    chai.expect(restored.target).to.deep.equal({ id: student.id, name: 'Jane Mary Smith', type: 'student' });
    const rAgain = await login(studentEmail);
    chai.expect(rAgain.r.body.schools.map((school) => school.id)).to.deep.equal([schoolID]);
  }).timeout(30000);

  /**
   * the delete of an account keeps its traces (deleted); an invitation creates it again, the roles given again are
   * active, the others stay traces
   */
  it('should delete an account, keep its traces, and create it again by an invitation', async () => {
    // a school, its admin, and a member who is student and professor
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const memberCookie = await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const body = { email: studentEmail, school: { role: 'professor' } };
    chai
      .expect((await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body })).status)
      .to.equal(200);

    // case: the delete asks for the current password: none (400) or a wrong one (409) deletes nothing, the session goes on
    chai.expect((await api('delete', AuthPath, { cookie: memberCookie })).status).to.equal(400);
    const wrong = { password: 'Wrong#Pass99' };
    const rWrong = await api('delete', AuthPath, { cookie: memberCookie, body: wrong });
    chai.expect(rWrong.status).to.equal(409);
    chai.expect(rWrong.body.detail).to.equal('The current password is not correct');
    chai.expect((await api('get', `${AuthPath}/me`, { cookie: memberCookie })).status).to.equal(200);

    // call: the member deletes its account, with its current password
    const rDelete = await api('delete', AuthPath, { cookie: memberCookie, body: { password: Password } });
    chai.expect(rDelete.status).to.equal(200);

    // check: the session is ended, the login is refused, the records are traces marked deleted
    chai.expect((await api('get', `${AuthPath}/me`, { cookie: memberCookie })).status).to.equal(401);
    chai.expect((await login(studentEmail)).r.status).to.equal(401);
    let student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    let professor = await recordOf(ProfessorsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.user.status).to.equal('deleted');
    chai.expect(professor.user.status).to.equal('deleted');

    // call: the admin invites it again, only as a student
    const again = { email: studentEmail, school: { role: 'student' } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body: again });

    // check: a new user (a new id): both traces of the school are linked to it, and stay deleted until it logs in
    chai.expect(rInvite.status).to.equal(200);
    const newStudent = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    professor = await recordOf(ProfessorsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(newStudent.id).to.not.equal(student.id);
    chai.expect(newStudent.user.id).to.equal(newStudent.id);
    chai.expect(professor.id).to.equal(newStudent.id);
    chai.expect(newStudent.user.status).to.equal('deleted');

    // call: it sets its password and logs in
    await setPassword(studentEmail);
    const { r } = await login(studentEmail);

    // check: the student is active, the professor is still a trace
    chai.expect(r.status).to.equal(200);
    student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    professor = await recordOf(ProfessorsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.user.status).to.equal('active');
    chai.expect(professor.user.status).to.equal('deleted');
  }).timeout(30000);

  /**
   * a deleted account invited again by its school while it is active by another school: its traces are linked to it
   * and the role given again is active at once; a deleted account invited again that never logs in: its invitation
   * expires, its traces stay deleted
   */
  it('should link the traces of a deleted account to an active user, and keep them when an invitation expires', async () => {
    // a school with a member who is student and professor, who deletes its account
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const memberCookie = await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const professorBody = { email: studentEmail, school: { role: 'professor' } };
    await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body: professorBody });
    const rDeleteMember = await api('delete', AuthPath, { cookie: memberCookie, body: { password: Password } });
    chai.expect(rDeleteMember.status).to.equal(200);

    // call: it signs up another school as its first admin (a new user, active), then its first school invites it again
    const signup = { email: studentEmail, school: { name: 'South High School', description: 'South campus' } };
    const rSignup = await api('post', `${AuthPath}/signup`, { cookie: portalCookie, tenant: portalID(), body: signup });
    chai.expect(rSignup.status).to.equal(201);
    await setPassword(studentEmail);
    chai.expect((await login(studentEmail)).r.status).to.equal(200);
    const again = { email: studentEmail, school: { role: 'student' } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body: again });
    chai.expect(rInvite.status).to.equal(200);

    // check: the traces have the id of the active user; the student is active at once, the professor stays deleted
    const users = await UsersDatabase.collection(_ctx);
    const user = await users.findOne({ email: studentEmail });
    const student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    const professor = await recordOf(ProfessorsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.id).to.equal(user.id);
    chai.expect(professor.id).to.equal(user.id);
    chai.expect(student.user.status).to.equal('active');
    chai.expect(professor.user.status).to.equal('deleted');

    // call: another deleted account (its student trace) invited again, that never logs in: its invitation expires
    const otherCookie = await joinSchool(adminCookie, schoolID, otherStudentEmail, 'student');
    const rDeleteOther = await api('delete', AuthPath, { cookie: otherCookie, body: { password: Password } });
    chai.expect(rDeleteOther.status).to.equal(200);
    const otherAgain = { email: otherStudentEmail, school: { role: 'student' } };
    await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body: otherAgain });
    await users.updateOne({ email: otherStudentEmail }, { $set: { createdTimestamp: '2026-01-01T10:00:00.000Z' } });
    const cleanupCtx = {
      reqID: 'Test-Users-Auth-Cleanup',
      lang: 'en',
      tenantID: portalID(),
      userID: 'cleanup pending',
      username: 'cleanup pending',
    };
    const res = await UsersService.deleteExpiredPending(cleanupCtx);

    // check: the user is removed again, its trace stays, deleted
    chai.expect(res.value.length).to.equal(1);
    chai.expect(await users.findOne({ email: otherStudentEmail })).to.equal(null);
    const otherTrace = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, otherStudentEmail);
    chai.expect(otherTrace.user.status).to.equal('deleted');
  }).timeout(30000);

  /**
   * the setting of the school deletes the records of the removed members (and their places in the groups)
   */
  it('should delete the records of the removed members by the setting of the school', async () => {
    // a school, its admin, a student in a group
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    const rGroup = await api('post', '/api/v1/groups', {
      cookie: adminCookie,
      tenant: schoolID,
      body: { name: 'Group A', students: [{ id: student.id }] },
    });
    chai.expect(rGroup.status).to.equal(201);

    // call: the admin chooses to delete the removed members, then removes the student
    const settingsPath = `${SchoolsConstants.ApiPath}/${schoolID}/settings`;
    const settings = { removedMembers: 'delete' };
    const rSettings = await api('put', settingsPath, { cookie: adminCookie, tenant: schoolID, body: settings });
    chai.expect(rSettings.status).to.equal(200);
    const rRead = await api('get', settingsPath, { cookie: adminCookie, tenant: schoolID });
    chai.expect(rRead.body).to.deep.equal({ ...settings, classmates: 'show' }); // the default of the other settings
    const rDelete = await api('delete', `${StudentsConstants.ApiPath}/${student.id}`, {
      cookie: adminCookie,
      tenant: schoolID,
    });
    chai.expect(rDelete.status).to.equal(200);

    // check: no record, and not in the group anymore
    chai.expect(await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail)).to.equal(undefined);
    const rGroupAfter = await api('get', `/api/v1/groups/${rGroup.body.id}`, { cookie: adminCookie, tenant: schoolID });
    chai.expect(rGroupAfter.body.students).to.deep.equal([]);

    // check: the settings of another school can not be read or changed by this admin
    const otherPath = `${SchoolsConstants.ApiPath}/${portalID()}/settings`;
    chai.expect((await api('get', otherPath, { cookie: adminCookie, tenant: schoolID })).status).to.equal(403);
  }).timeout(30000);

  /**
   * the invitations that were not used in time are removed, with what they left (the pending record, the login)
   */
  it('should remove the invitations that were not used in time', async () => {
    // a school, its admin, a student that joined and one that never did
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const body = { email: otherStudentEmail, school: { role: 'student' } };
    chai
      .expect((await api('post', `${AuthPath}/invite`, { cookie: adminCookie, tenant: schoolID, body })).status)
      .to.equal(200);

    // stub: the invitation was sent long ago (older than the expiry)
    const users = await UsersDatabase.collection(_ctx);
    await users.updateOne({ email: otherStudentEmail }, { $set: { createdTimestamp: '2026-01-01T10:00:00.000Z' } });

    // call: the cleanup (it runs regularly)
    const cleanupCtx = {
      reqID: 'Test-Users-Auth-Cleanup',
      lang: 'en',
      tenantID: portalID(),
      userID: 'cleanup pending',
      username: 'cleanup pending',
    };
    const res = await UsersService.deleteExpiredPending(cleanupCtx);

    // check: only the expired one, with its record and its login; the other student is untouched
    chai.expect(res.value.length).to.equal(1);
    chai.expect(await users.findOne({ email: otherStudentEmail })).to.equal(null);
    chai.expect(await (await UsersAuthDatabase.collection(_ctx)).findOne({ id: otherStudentEmail })).to.equal(null);
    chai
      .expect(await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, otherStudentEmail))
      .to.equal(undefined);
    const student = await recordOf(StudentsConstants.ApiPath, adminCookie, schoolID, studentEmail);
    chai.expect(student.user.status).to.equal('active');
  }).timeout(30000);

  /**
   * what no logged-in user did is in the events too, with the user that did it: the start (the setup user: the portal
   * school, the invitation of the first portal admin) and the removal of a signup and of an invitation that were not
   * used in time (the pending cleanup user)
   */
  it('should keep the events of the start and of the removal of what was not used in time', async () => {
    // the start: the portal school (the events without a school) and its first portal admin (the portal school)
    const portalCookie = await startPortal();
    const globalEvents = await EventsDatabase.collection(_ctx);
    const portalEvents = await EventsDatabase.collection({ ..._ctx, tenantID: portalID() });
    const setupUser = { id: 'setup', username: 'setup' };
    const schoolsStart = await globalEvents.find({ messageID: 'schools.post', user: setupUser }).toArray();
    chai.expect(schoolsStart.map((event) => event.target.name)).to.deep.equal(['Portal School']);
    const usersStart = await portalEvents.find({ messageID: 'users.post', user: setupUser }).toArray();
    chai.expect(usersStart.length).to.equal(1);

    // a signup that nobody logged in to, older than the expiry (the school and its first admin)
    const body = { email: schoolAdminEmail, school: { name: 'North High School', description: 'North campus' } };
    const rSignup = await api('post', `${AuthPath}/signup`, { cookie: portalCookie, tenant: portalID(), body });
    chai.expect(rSignup.status).to.equal(201);
    const createdLongAgo = { $set: { createdTimestamp: '2026-01-01T10:00:00.000Z' } };
    await (await SchoolsDatabase.collection(_ctx)).updateOne({ name: 'North High School' }, createdLongAgo);
    await (await UsersDatabase.collection(_ctx)).updateOne({ email: schoolAdminEmail }, createdLongAgo);

    // call: the cleanups (they run regularly, with the portal school and the pending cleanup user)
    const cleanupCtx = {
      reqID: 'Test-Users-Auth-Cleanup',
      lang: 'en',
      tenantID: portalID(),
      userID: 'cleanup pending',
      username: 'cleanup pending',
    };
    // the expired school, with its first admin (invited only to it, it never logged in): nothing is left for the users
    chai.expect((await SchoolsService.deleteExpiredPending(cleanupCtx)).value.length).to.equal(1);
    chai.expect(await (await UsersDatabase.collection(_ctx)).findOne({ email: schoolAdminEmail })).to.equal(null);
    chai.expect((await UsersService.deleteExpiredPending(cleanupCtx)).value.length).to.equal(0);

    // check: the expired school and the expired user are in the events of the portal school, by the cleanup user
    const removedFilter = { messageID: { $in: ['schools.expire', 'users.delete'] } };
    const removedEvents = await portalEvents.find(removedFilter).toArray();
    chai.expect(removedEvents.map((event) => event.messageID)).to.have.members(['schools.expire', 'users.delete']);
    const cleanupUser = { id: 'cleanup pending', username: 'cleanup pending' };
    chai.expect(removedEvents.map((event) => event.user)).to.deep.equal([cleanupUser, cleanupUser]);
  }).timeout(30000);

  /**
   * a portal admin removes another portal admin (its role on the portal school); a role patch for a user that is not
   * a member of the portal school is not found (a role is given by an invite)
   */
  it('should let a portal admin remove another portal admin', async () => {
    // a second portal admin, invited (pending), and a user of another school
    const portalCookie = await startPortal();
    const body = { email: 'second.admin@testdomain.test', school: { role: 'portal-admin' } };
    const rInvite = await api('post', `${AuthPath}/invite`, { cookie: portalCookie, tenant: portalID(), body });
    chai.expect(rInvite.status).to.equal(200);
    const users = await UsersDatabase.collection(_ctx);
    const second = await users.findOne({ email: 'second.admin@testdomain.test' });
    await startSchool(portalCookie);
    const schoolAdmin = await users.findOne({ email: schoolAdminEmail });

    // call: the portal admin removes the role of the second one
    const rolesPath = `${AuthPath}/school/user/${second.id}`;
    const remove = { remove: { roles: ['portal-admin'] } };
    const rRemove = await api('patch', rolesPath, { cookie: portalCookie, tenant: portalID(), body: remove });

    // check: removed, one portal admin is left
    chai.expect(rRemove.status).to.equal(200);
    const rAdmins = await api('get', `${UsersConstants.ApiPath}/portal-admins`, {
      cookie: portalCookie,
      tenant: portalID(),
    });
    chai.expect(rAdmins.body.data.map((item) => item.email)).to.deep.equal([portalAdminEmail]);

    // case: the admin of a school is not a member of the portal school: not found
    const otherPath = `${AuthPath}/school/user/${schoolAdmin.id}`;
    const rOther = await api('patch', otherPath, { cookie: portalCookie, tenant: portalID(), body: remove });
    chai.expect(rOther.status).to.equal(404);
  }).timeout(30000);

  /**
   * a portal admin can remove its own role; the start invites the configured portal admin again
   */
  it('should let a portal admin remove its own role and invite the configured one again at the start', async () => {
    // the first portal admin
    const cookie = await startPortal();
    const rMe = await api('get', `${AuthPath}/me`, { cookie });

    // call: it removes its own portal-admin role
    const rRemove = await api('patch', `${AuthPath}/school/user/${rMe.body.userID}`, {
      cookie,
      tenant: portalID(),
      body: { remove: { roles: ['portal-admin'] } },
    });

    // check: removed, it is not a portal admin anymore
    chai.expect(rRemove.status).to.equal(200);
    chai.expect((await api('get', SchoolsConstants.ApiPath, { cookie, tenant: portalID() })).status).to.equal(403);

    // call: the next start (no active portal admin)
    mails = [];
    process.env.SMALL_API_PORTAL_ADMIN_EMAIL = portalAdminEmail;
    const invited = await UsersAuthSetupService.init();

    // check: invited again (an active user: the invitation), a portal admin again
    chai.expect(invited).to.equal(true);
    await waitFor(() => mails.length > 0);
    chai.expect(mails.map((mail) => mail.to)).to.deep.equal([portalAdminEmail]);
    const { cookie: cookieAgain } = await login(portalAdminEmail);
    chai
      .expect((await api('get', SchoolsConstants.ApiPath, { cookie: cookieAgain, tenant: portalID() })).status)
      .to.equal(200);

    // check: the next start does nothing (an active portal admin)
    chai.expect(await UsersAuthSetupService.init()).to.equal(false);
  }).timeout(30000);

  /**
   * only a portal admin deletes a school, with everything of it: the collections of the school, the users invited only
   * to it that never logged in (with their login); its members keep their accounts, without the school
   */
  it('should let only a portal admin delete a school, with all its data', async () => {
    // a school, its admin, a student who logged in, a class, a student invited who never logged in
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const admin = { cookie: adminCookie, tenant: schoolID };
    const memberCookie = await joinSchool(adminCookie, schoolID, studentEmail, 'student');
    const rClass = await api('post', ClassesConstants.ApiPath, { ...admin, body: { name: 'Mathematics 1A' } });
    chai.expect(rClass.status).to.equal(201);
    const pending = { email: otherStudentEmail, school: { role: 'student' } };
    chai.expect((await api('post', `${AuthPath}/invite`, { ...admin, body: pending })).status).to.equal(200);
    const path = `${SchoolsConstants.ApiPath}/${schoolID}`;

    // case: its admin can not delete it
    chai.expect((await api('delete', path, admin)).status).to.equal(403);

    // call: the portal admin deletes it
    const rDelete = await api('delete', path, { cookie: portalCookie, tenant: portalID() });
    chai.expect(rDelete.status).to.equal(200);

    // check: no collection of the school is left (its students, admins, classes, events, ...)
    const db = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name);
    chai.expect(names.filter((name) => name.endsWith(`_${schoolID}`))).to.deep.equal([]);

    // check: the user invited only to it is removed with its login; the student keeps its account, without the school
    chai.expect(await (await UsersDatabase.collection(_ctx)).findOne({ email: otherStudentEmail })).to.equal(null);
    chai.expect(await (await UsersAuthDatabase.collection(_ctx)).findOne({ id: otherStudentEmail })).to.equal(null);
    const rMe = await api('get', `${AuthPath}/me`, { cookie: memberCookie });
    chai.expect(rMe.status).to.equal(200);
    chai.expect(rMe.body.schools).to.deep.equal([]);
  }).timeout(30000);

  /**
   * a school admin disables its own school only with its current password (it can not undo it); a portal admin makes
   * it active again
   */
  it('should let a school admin disable its own school only with its current password', async () => {
    const portalCookie = await startPortal();
    const { schoolID, adminCookie } = await startSchool(portalCookie);
    const admin = { cookie: adminCookie, tenant: schoolID };
    const path = `${SchoolsConstants.ApiPath}/${schoolID}`;
    const disable = { set: { status: 'disabled' } };

    // case: no password (400), a wrong one (409): the school stays active, the session goes on
    chai.expect((await api('patch', path, { ...admin, body: disable })).status).to.equal(400);
    const rWrong = await api('patch', path, { ...admin, body: { ...disable, password: 'Wrong#Pass99' } });
    chai.expect(rWrong.status).to.equal(409);
    chai.expect(rWrong.body.detail).to.equal('The current password is not correct');
    chai.expect((await api('get', ClassesConstants.ApiPath, admin)).status).to.equal(200);

    // call: with its password
    const rDisable = await api('patch', path, { ...admin, body: { ...disable, password: Password } });
    chai.expect(rDisable.status).to.equal(200);

    // check: the school refuses its members, its admin too: 403 with its code (the UI shows the school selection, the
    // session goes on), as soon as the resync updated its users
    await TestsUtils.waitUntil(async () => {
      const rRefused = await api('get', ClassesConstants.ApiPath, admin);
      chai.expect(rRefused.status).to.equal(403);
      chai.expect(rRefused.body.code).to.equal('school-unavailable');
    });

    // call: the portal admin makes it active again (the admin asks for it)
    const rActive = await api('put', path, { cookie: portalCookie, tenant: portalID(), body: { status: 'active' } });
    chai.expect(rActive.status).to.equal(200);
    await TestsUtils.waitUntil(async () => {
      chai.expect((await api('get', ClassesConstants.ApiPath, admin)).status).to.equal(200);
    });
  }).timeout(30000);
});
