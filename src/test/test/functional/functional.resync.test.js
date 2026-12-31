const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');
const TestsUtils = require('../../tests.utils.js');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');
const ResyncService = require('../../../services/resync/resync.service.js');
const SchoolsDatabase = require('../../../services/schools/schools.database.js');
const AdminsDatabase = require('../../../services/admins/admins.database.js');
const GroupsDatabase = require('../../../services/groups/groups.database.js');
const ProfessorsDatabase = require('../../../services/professors/professors.database.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');
const StudentsConstants = require('../../../services/students/students.constants.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthDatabase = require('../../../services/users-auth/users-local-auth.database.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSessionsDatabase = require('../../../services/users-auth/users-auth.sessions.database.js');
const UsersAuthSessionsService = require('../../../services/users-auth/users-auth.sessions.service.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');

/**
 * the changes that are not notified, or whose notification was lost, with the database: they are saved, and the
 * services that did not get them are called again, or the resync of the school updates all their references
 */
describe('Resync Functional', function () {
  const schoolID = '00000000-0000-4000-8000-0000000000a1';
  const otherSchoolID = '00000000-0000-4000-8000-0000000000a2';
  const portalID = TestConstants.PortalSchoolID;
  const _ctx = { reqID: 'Test-Resync', tenantID: schoolID, lang: 'en' };
  const portalCtx = { ..._ctx, tenantID: portalID };

  // the objects of the school: { jane, math } a student and its class
  let objs = null;

  /**
   * a school with a student and its class; by the services, so its references are right
   */
  const addObjects = async () => {
    const roles = [{ id: schoolID, roles: ['student'] }];
    const rJane = await UsersRest.post({ email: 'jane@testdomain.test', name: 'jane', schools: roles }, _ctx);
    chai.expect(rJane.status).to.equal(201);
    await UsersRest.activate(rJane.value.id, _ctx);

    const classInfo = { name: 'Math', description: 'Math 1', credits: 5, required: 'required' };
    const rMath = await ClassesRest.post(classInfo, _ctx);
    chai.expect(rMath.status).to.equal(201);
    await StudentsRest.put(rJane.value.id, { classes: [{ id: rMath.value.id }] }, _ctx);

    return { jane: rJane.value.id, math: rMath.value.id };
  };

  const getStudent = async (id) => {
    return await (await StudentsDatabase.collection(_ctx)).findOne({ id });
  };

  const getUser = async (id) => {
    return await (await UsersDatabase.collection(_ctx)).findOne({ id });
  };

  /**
   * the user of a student, of a professor or of an admin as it is kept there: { name, status, ... }; null without it
   * service: StudentsDatabase, ProfessorsDatabase or AdminsDatabase
   */
  const getReferencedUser = async (database, id) => {
    const target = await (await database.collection(_ctx)).findOne({ id });
    return target && target.user;
  };

  /**
   * a user that has logged in, with this role in the school; returns its id
   */
  const addUser = async (name, role) => {
    const roles = [{ id: schoolID, roles: [role] }];
    const rUser = await UsersRest.post({ email: `${name}@testdomain.test`, name, schools: roles }, _ctx);
    chai.expect(rUser.status, name).to.equal(201);
    await UsersRest.activate(rUser.value.id, _ctx);
    return rUser.value.id;
  };

  /**
   * all the objects of the school that keep a user, or keep an object that has one, as they are in the database
   */
  const getAllWithUsers = async () => {
    const res = {};
    for (const database of [StudentsDatabase, ProfessorsDatabase, AdminsDatabase, GroupsDatabase, SchedulesDatabase]) {
      const collection = await database.collection(_ctx);
      res[collection.collectionName] = await collection.find({}).sort({ id: 1 }).toArray();
    }
    return res;
  };

  const getOneSchedule = async (id) => {
    return await (await SchedulesDatabase.collection(_ctx)).findOne({ id });
  };

  /**
   * two students, two professors and two groups: { students: [jane, john], professors: [...], groups: [...] } their ids
   */
  const addTargets = async () => {
    const postUser = async (name, role) => {
      const roles = [{ id: schoolID, roles: [role] }];
      const rUser = await UsersRest.post({ email: `${name}@testdomain.test`, name, schools: roles }, _ctx);
      chai.expect(rUser.status, name).to.equal(201);
      return rUser.value.id;
    };
    const postGroup = async (name) => (await GroupsRest.post({ name, students: [] }, _ctx)).value.id;

    return {
      students: [objs.jane, await postUser('john', 'student')],
      professors: [await postUser('emily', 'professor'), await postUser('oliver', 'professor')],
      groups: [await postGroup('First'), await postGroup('Second')],
    };
  };

  /**
   * the lists of a schedule: the first and / or the second of the students, of the professors and of the groups
   * example: getLists(targets, [1]) -> { students: [{ id: john }], professors: [{ id: oliver }], groups: [...] }
   */
  const getLists = (targets, positions) => {
    const getList = (ids) => positions.map((position) => ({ id: ids[position] }));
    return {
      students: getList(targets.students),
      professors: getList(targets.professors),
      groups: getList(targets.groups),
    };
  };

  /**
   * a new schedule of the class math, with these lists; returns its id
   */
  const postSchedule = async (name, lists) => {
    const rSchedule = await SchedulesRest.post({ name, class: objs.math, schedules: [], ...lists }, _ctx);
    chai.expect(rSchedule.status, name).to.equal(201);
    return rSchedule.value.id;
  };

  /**
   * the schedules that the targets keep: { students: [the ones of jane, the ones of john], professors, groups }
   */
  const getSchedules = async (targets) => {
    const services = { students: StudentsRest, professors: ProfessorsRest, groups: GroupsRest };
    const res = {};
    for (const [name, rest] of Object.entries(services)) {
      const [first, second] = targets[name];
      const rFirst = await rest.getOne(first, null, _ctx);
      const rSecond = await rest.getOne(second, null, _ctx);
      res[name] = [rFirst.value.schedules, rSecond.value.schedules];
    }
    return res;
  };

  /**
   * every service keeps the same schedules: the names of the first target and of the second one
   */
  const expectSchedules = async (targets, first, second) => {
    const getNames = (schedules = []) => schedules.map(({ name }) => name).sort(); // none: it never had one
    const schedules = await getSchedules(targets);
    for (const name of ['students', 'professors', 'groups']) {
      chai.expect(schedules[name].map(getNames), name).to.deep.equal([first, second]);
    }
  };

  /**
   * who has the class math: jane, the professor emily, and two schedules of them and of a group
   * returns { emily, targets, algebra } their ids; targets: see addTargets (the first ones have the schedules)
   */
  const addMathSchedules = async () => {
    const targets = await addTargets();
    const [emily] = targets.professors;
    await ProfessorsRest.put(emily, { classes: [{ id: objs.math }] }, _ctx);
    const algebra = await postSchedule('Algebra', getLists(targets, [0]));
    await postSchedule('Geometry', getLists(targets, [0]));
    return { emily, targets, algebra };
  };

  /**
   * everyone that has the class math keeps it so: math is { name?, status? }
   * list: what jane and emily have in their classes, [math] or [] when it was deleted
   */
  const expectMath = async ({ emily, targets, algebra }, math, list = [math]) => {
    const { classes: classesOfJane } = await getStudent(objs.jane);
    const { value: professor } = await ProfessorsRest.getOne(emily, null, _ctx);
    for (const classes of [classesOfJane, professor.classes]) {
      chai.expect(classes).to.have.length(list.length);
      list.forEach((item, index) => chai.expect(classes[index]).to.include(item));
    }

    // the schedules, and where they are kept
    chai.expect((await SchedulesRest.getOne(algebra, null, _ctx)).value.class).to.include(math);
    const schedules = await getSchedules(targets);
    for (const name of ['students', 'professors', 'groups']) {
      const [schedulesOfFirst] = schedules[name];
      chai.expect(schedulesOfFirst, name).to.have.length(2);
      schedulesOfFirst.forEach((schedule) => chai.expect(schedule.class, name).to.include(math));
    }
  };

  /**
   * the calls of the target services are kept: [{ name: 'students', referenceServiceName?, referenceIDs? }]
   * failedName: the name of a service that fails
   */
  const watchCalls = (failedName = null) => {
    const { resync } = RestCommsUtils;
    const calls = [];
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (serviceName, resyncInfo, ctx) => {
      const name = serviceName.replace('-internal', '');
      const { job, previousIDs, ...referencesInfo } = resyncInfo;
      calls.push({ name, ...referencesInfo });

      const error = { message: 'Failed', error: new Error('Failed') };
      return name === failedName ? { status: 503, error } : await resync(serviceName, resyncInfo, ctx);
    });
    return { calls, restore: () => stub.restore() };
  };

  /**
   * wait until the resync service has nothing to do: a change that it received is executed right after its answer
   */
  const waitForResync = async () => {
    const collection = await ResyncDatabase.globalCollection(_ctx);
    await TestsUtils.waitUntil(async () => {
      const inWork = [{ lock: { $ne: null } }, { hasNotifications: true }, { waitingResyncTimestamp: { $ne: null } }];
      chai.expect(await collection.countDocuments({ $or: inWork })).to.equal(0);
      chai.expect([...(await getSaved()), ...(await getSaved(portalCtx))]).to.deep.equal([]);
    });
  };

  /**
   * the notifications to these services fail, as when their process is stopped
   */
  const failNotifications = (subscribers) => {
    const { notification } = RestCommsUtils;
    const lost = { status: 500, error: { message: 'connect ECONNREFUSED', error: new Error('connect ECONNREFUSED') } };
    return sinon.stub(RestCommsUtils, 'notification').callsFake(async (name, ...args) => {
      return subscribers.includes(name.replace('-internal', '')) ? lost : await notification(name, ...args);
    });
  };

  /**
   * the notifications of a service to these ones are lost, as when their process is stopped (the calls to them fail);
   * the resync service saves them, but it does not send them now (as when another work calls the services): this is
   * left to its timer (notifyAllTargetServices)
   * isSaveLost: they can not be saved either
   */
  const loseNotifications = async (subscribers, isSaveLost = false) => {
    await waitForResync(); // the changes before it
    const stubNotification = failNotifications(subscribers);
    const { post } = RestCommsUtils;
    const lost = { status: 500, error: { message: 'connect ECONNREFUSED', error: new Error('connect ECONNREFUSED') } };
    const stubPost = sinon.stub(RestCommsUtils, 'post').callsFake(async (name, ...args) => {
      const isSave = name === ResyncConstants.ServiceNameInternal;
      return isSave && isSaveLost ? lost : await post(name, ...args);
    });
    const locked = { status: 409, error: { message: 'Locked' } };
    const stubLock = sinon.stub(ResyncLocksService, 'lockForNotifications').resolves(locked);
    return () => {
      stubNotification.restore();
      stubPost.restore();
      stubLock.restore();
    };
  };

  /**
   * the saved notifications of a school, without what changes: ['classes students <id>', ...]
   */
  const getSaved = async (ctx = _ctx) => {
    const collection = await ResyncDatabase.collection(ctx);
    const saved = await collection.find({ referenceServiceName: { $ne: null } }).toArray();
    return saved.map((item) => `${item.referenceServiceName} ${item.targetServiceName} ${item.referenceID}`).sort();
  };

  /**
   * the services that are saved for the resync of all the references of a school: ['students', ...]
   */
  const getSavedResync = async (ctx = _ctx) => {
    const collection = await ResyncDatabase.collection(ctx);
    const saved = await collection.find({ referenceServiceName: null }).toArray();
    return saved.map((item) => item.targetServiceName);
  };

  /**
   * the lock of a process that has stopped expires: 5 minutes later
   */
  const expireLock = async (targetServiceName) => {
    const collection = await ResyncDatabase.globalCollection(_ctx);
    const change = { $set: { 'lock.expiresAt': '2026-01-01T00:00:00.000Z' } };
    const r = await collection.updateOne({ schoolID, targetServiceName, lock: { $ne: null } }, change);
    chai.expect(r.modifiedCount).to.equal(1);
  };

  /**
   * the names of the collections of a school: ['classes_<id>', ...]
   */
  const getCollections = async (id) => {
    const db = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    return collections.map(({ name }) => name).filter((name) => name.endsWith(`_${id}`));
  };

  /**
   * notify the target services as the timer does it (after a work in progress)
   */
  const notifyAllTargetServices = async () => {
    const collection = await ResyncDatabase.globalCollection(_ctx);
    await TestsUtils.waitUntil(async () => {
      chai.expect(await collection.countDocuments({ lock: { $ne: null } })).to.equal(0);
    });
    return await ResyncService.notifyAllTargetServices();
  };

  /**
   * the titles of the internal jobs of the school: ['jobs.resync.notifications', ...]
   */
  const getInternalJobs = async () => {
    const jobs = await (await JobsDatabase.collection(_ctx)).find({ isInternal: true }).toArray();
    return jobs.map(({ titleID }) => titleID);
  };

  /**
   * the time of the regular resync of the school has come
   */
  const setResyncTime = async () => {
    await ResyncSchoolsService.postSchoolResync(schoolID, _ctx);
    const collection = await ResyncDatabase.globalCollection(_ctx);
    await collection.updateOne({ id: schoolID }, { $set: { lastResyncTimestamp: '2026-01-01T00:00:00.000Z' } });
  };

  /**
   * a request of a portal admin
   */
  const post = async (path) => {
    return await supertest(TestConstants.WebServer)
      .post(path)
      .set('x-tenant-id', portalID)
      .set('Origin', TestConstants.WebServer);
  };

  /**
   * the calls of the Jobs page of a portal admin: the list, a job with its inner jobs, a cancel
   */
  const request = async (method, path, body) => {
    return await supertest(TestConstants.WebServer)
      [method](`${JobsRest.Constants.ApiPath}${path}`)
      .set('x-tenant-id', portalID)
      .set('Origin', TestConstants.WebServer)
      .send(body);
  };
  const getJobs = async () => (await request('get', '?projection=id,state,percentage')).body.data;
  const cancelJob = async (id) => await request('put', `/${id}/state`, { state: 'cancelled' });

  /**
   * the resync of all the schools, until its job ended and no service is locked
   */
  const resyncAllSchools = async () => {
    const res = await post(ResyncConstants.ApiPath);
    chai.expect(res.status).to.equal(202);
    const collection = await ResyncDatabase.globalCollection(_ctx);
    let job = null;
    await TestsUtils.waitUntil(async () => {
      job = (await JobsRest.getOne(res.body.jobID, null, portalCtx)).value;
      chai.expect(job.state).to.be.oneOf(['success', 'failed', 'cancelled']);
      chai.expect(await collection.countDocuments({ lock: { $ne: null } })).to.equal(0);
    });
    return job;
  };

  /**
   * the resync of a school, until its job ended
   */
  const resyncSchool = async (id = schoolID) => {
    const res = await post(`${ResyncConstants.ApiPath}/${id}`);
    if (res.status !== 202) {
      return { status: res.status, body: res.body };
    }
    for (;;) {
      const r = await JobsRest.getOne(res.body.jobID, null, portalCtx);
      const collection = await ResyncDatabase.globalCollection(_ctx);
      const school = await collection.findOne({ id });
      if (!['notstarted', 'inprogress'].includes(r.value.state) && !school.waitingResyncTimestamp) {
        return { status: res.status, job: r.value, school };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  /**
   * resync the school again: right after the end of its job the resync is still saved for a moment (409)
   */
  const resyncSchoolAgain = async () => {
    return await TestsUtils.waitUntil(async () => {
      const r = await resyncSchool();
      chai.expect(r.status).to.equal(202);
      return r;
    });
  };

  /**
   * update what was lost: with the saved notifications, or, when they could not be saved either, with the resync of the
   * school
   */
  const updateLater = async (isSaveLost) => {
    if (isSaveLost) {
      chai.expect(await getSaved()).to.deep.equal([]);
      chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    } else {
      chai.expect((await notifyAllTargetServices()).status).to.equal(200);
    }

    await waitForResync(); // the students of the changed groups are updated right after it
  };

  before(async function () {});

  beforeEach(async function () {
    // the resync service reads the jobs of the works more often than it does it in production
    sinon.stub(ResyncConstants.JobPoll, 'Interval').value(5);
    sinon.stub(ResyncConstants.JobPoll, 'MaxInterval').value(20);
    sinon.stub(ResyncConstants.Lock, 'RetryInterval').value(5);

    // the caller of the requests, a portal admin (the roles of the routes are tested with the accounts:
    // functional.users-auth.test.js)
    const schools = [{ id: portalID, roles: ['portal-admin'] }];
    const caller = { userID: 'user.id', username: 'user.email', tenantVerified: true, tenantName: 'Portal', schools };
    sinon.stub(UsersAuthRest, 'validate').resolves({ status: 200, value: caller });

    // the schools with their versions, and nothing else
    await TestsUtils.cleanupDatabase(_ctx);
    await TestsUtils.cleanupDatabase(portalCtx);
    await SchoolsRest.post({ id: schoolID, name: 'GitHub University', status: 'active' }, portalCtx);
    await SchoolsRest.post({ id: otherSchoolID, name: 'Local Highschool', status: 'active' }, portalCtx);
    objs = await addObjects();
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
    await TestsUtils.cleanupDatabase(portalCtx);
    await (await UsersAuthDatabase.collection(_ctx)).deleteMany();
    await (await UsersAuthSessionsDatabase.collection(_ctx)).deleteMany();
  });

  after(async function () {});

  /**
   * a portal admin asks for the resync of a school: the services that have references are called, one after the other,
   * and the job and the event, in the Portal School, name who asked for it
   */
  it('should call the services that have references', async () => {
    const watch = watchCalls();
    const { status, job, school } = await resyncSchool();
    watch.restore();

    chai.expect(status).to.equal(202);
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    chai.expect(watch.calls).to.deep.equal(names.map((name) => ({ name })));
    chai.expect(job.state).to.equal('success');
    chai.expect(job.innerJobs.map((innerJob) => innerJob.state)).to.deep.equal(names.map(() => 'success'));
    chai.expect(school.waitingResyncTimestamp).to.equal(null);
    chai.expect(await getSavedResync()).to.deep.equal([]);

    const rJobs = await JobsRest.getAll('', portalCtx);
    chai.expect(rJobs.value.map(({ user }) => user.id)).to.deep.equal(['user.id']);
    chai.expect(rJobs.value[0]._lang_en.title).to.equal("Resync of the references of the school 'GitHub University'");
    const rEvents = await EventsRest.getAll('messageID=resync.start', portalCtx);
    chai.expect(rEvents.value.map((event) => event.user.username)).to.deep.equal(['user.email']);
  }).timeout(20000);

  /**
   * a schedule was renamed while the services that reference it were stopped: only its id is saved, one for each of them;
   * they are called later with it, and nothing is left
   */
  it('should notify later the change of a schedule', async () => {
    const algebra = await postSchedule('Algebra', { students: [], professors: [], groups: [] });
    const restore = await loseNotifications(['students', 'professors', 'groups']);
    await SchedulesRest.put(algebra, { name: 'Linear algebra' }, _ctx);
    restore();

    // saved: only ids
    chai
      .expect(await getSaved())
      .to.deep.equal([
        `schedules groups ${algebra}`,
        `schedules professors ${algebra}`,
        `schedules students ${algebra}`,
      ]);
    const collection = await ResyncDatabase.collection(_ctx);
    const [saved] = await collection.find({}).toArray();
    chai
      .expect(Object.keys(saved))
      .to.have.members([
        '_id',
        'id',
        'referenceServiceName',
        'targetServiceName',
        'referenceID',
        'expiresAt',
        'createdTimestamp',
        'lastModifiedTimestamp',
        'modifiedCount',
      ]);
    chai.expect(saved.expiresAt - new Date()).to.be.within(7 * 24 * 3600 * 1000 - 10000, 7 * 24 * 3600 * 1000);

    // notified again, and nothing is left; the admins do not see these jobs
    const watch = watchCalls();
    chai.expect((await notifyAllTargetServices()).value).to.equal(3); // at the same time, in any order
    const names = ['professors', 'students', 'groups'];
    const referencesInfo = { referenceServiceName: 'schedules', referenceIDs: [algebra] };
    chai.expect(watch.calls).to.have.deep.members(names.map((name) => ({ name, ...referencesInfo })));
    chai.expect(await getSaved()).to.deep.equal([]);
    chai.expect((await JobsRest.getAll('', _ctx)).value).to.deep.equal([]);

    // the next time there is nothing to do
    chai.expect((await notifyAllTargetServices()).value).to.equal(0);
    watch.restore();
    chai.expect(watch.calls).to.have.length(3);
  }).timeout(20000);

  /**
   * the groups were changed while the students service was stopped, and the notifications could not be saved: the resync
   * of the school updates the groups of the students, also of the ones that joined a group or left it
   */
  it('should update the groups of the students', async () => {
    const roles = [{ id: schoolID, roles: ['student'] }];
    const rJohn = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const john = rJohn.value.id;
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const games = (await GroupsRest.post({ name: 'Games', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const art = (await GroupsRest.post({ name: 'Art', students: [{ id: objs.jane }, { id: john }] }, _ctx)).value.id;
    const getNames = async (id) => (await getStudent(id)).groups.map(({ name }) => name).sort();

    // chess has john instead of jane, games has another name, art is deleted, music is new
    const restore = await loseNotifications(['students'], true);
    await GroupsRest.put(chess, { students: [{ id: john }] }, _ctx);
    await GroupsRest.put(games, { name: 'Board games' }, _ctx);
    await GroupsRest.delete(art, _ctx);
    await GroupsRest.post({ name: 'Music', students: [{ id: objs.jane }, { id: john }] }, _ctx);
    restore();
    chai.expect(await getNames(objs.jane)).to.deep.equal(['Art', 'Chess', 'Games']);
    chai.expect(await getNames(john)).to.deep.equal(['Art']);

    // resync
    const { job } = await resyncSchool();
    chai.expect(job.state).to.equal('success');
    chai.expect(await getNames(objs.jane)).to.deep.equal(['Board games', 'Music']);
    chai.expect(await getNames(john)).to.deep.equal(['Chess', 'Music']);

    // the references have the version of their group
    const { groups } = await getStudent(john);
    const rChess = await GroupsRest.getOne(chess, null, _ctx);
    chai.expect(groups.find(({ id }) => id === chess).modifiedCount).to.equal(rChess.value.modifiedCount);

    // the next one changes nothing
    const before = [await getStudent(objs.jane), await getStudent(john)];
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    chai.expect([await getStudent(objs.jane), await getStudent(john)]).to.deep.equal(before);
  }).timeout(20000);

  /**
   * only the notifications of some groups were lost, and they were saved: the students of these groups are updated
   * later, also the ones that joined them or left them
   */
  it('should update later the groups whose notifications were lost', async () => {
    const roles = [{ id: schoolID, roles: ['student'] }];
    const rJohn = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const john = rJohn.value.id;
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const art = (await GroupsRest.post({ name: 'Art', students: [{ id: objs.jane }, { id: john }] }, _ctx)).value.id;

    // chess has another name, and john instead of jane; art is deleted; music is new
    const restore = await loseNotifications(['students']);
    await GroupsRest.put(chess, { name: 'Chess club', students: [{ id: john }] }, _ctx);
    await GroupsRest.delete(art, _ctx);
    const music = (await GroupsRest.post({ name: 'Music', students: [{ id: objs.jane }] }, _ctx)).value.id;
    restore();
    const saved = [chess, art, music].map((id) => `groups students ${id}`).sort();
    chai.expect(await getSaved()).to.deep.equal(saved);

    // notified again
    chai.expect((await notifyAllTargetServices()).value).to.equal(1);
    chai.expect(await getSaved()).to.deep.equal([]);
    const getNames = async (id) => (await getStudent(id)).groups.map(({ name }) => name);
    chai.expect(await getNames(objs.jane)).to.deep.equal(['Music']);
    chai.expect(await getNames(john)).to.deep.equal(['Chess club']);
  }).timeout(20000);

  /**
   * jane leaves a group after the resync has read it with its students: this change is saved, and it is done after the
   * resync, so jane does not have the group at the end
   */
  it('should not add back a group that a student has just left', async () => {
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    await waitForResync();

    // she leaves it right after the read of the groups
    const { enumAll } = RestCommsUtils;
    let isRead = false;
    const stub = sinon.stub(RestCommsUtils, 'enumAll').callsFake(async (serviceName, query, ...args) => {
      const r = await enumAll(serviceName, query, ...args);
      if (query.includes('students.id') && !isRead) {
        isRead = true;
        chai.expect(r.value[0].students).to.deep.equal([{ id: objs.jane }]);
        await GroupsRest.put(chess, { students: [] }, _ctx);
      }
      return r;
    });
    const { job } = await resyncSchool();
    stub.restore();

    chai.expect([job.state, isRead]).to.deep.equal(['success', true]);
    await waitForResync();
    chai.expect((await getStudent(objs.jane)).groups).to.deep.equal([]);
  }).timeout(20000);

  /**
   * jane is changed by another request between the read of her new group and its write: she still gets the group
   */
  it('should add a group to a student that is changed meanwhile', async () => {
    const { getAllByIDs } = RestCommsUtils;
    let isRead = false;
    const stub = sinon.stub(RestCommsUtils, 'getAllByIDs').callsFake(async (serviceName, ids, projection, ...args) => {
      const r = await getAllByIDs(serviceName, ids, projection, ...args);
      if (serviceName === 'groups-internal' && projection['students.id'] && !isRead) {
        isRead = true;
        await StudentsRest.put(objs.jane, { classes: [] }, _ctx);
      }
      return r;
    });
    await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx);
    await waitForResync();
    stub.restore();

    const { classes, groups } = await getStudent(objs.jane);
    chai.expect([isRead, classes]).to.deep.equal([true, []]);
    chai.expect(groups.map(({ name }) => name)).to.deep.equal(['Chess']);
  }).timeout(20000);

  /**
   * the resync service can not be called when a group changes: the students service is notified in the request; the
   * notification does not have the students of the group, it reads their ids
   */
  it('should update the students of a group without the resync service', async () => {
    const roles = [{ id: schoolID, roles: ['student'] }];
    const john = (await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx)).value.id;
    const getNames = async (id) => ((await getStudent(id)).groups || []).map(({ name }) => name);
    const restore = await loseNotifications([], true);
    const spy = sinon.spy(StudentsRest, 'resync');

    // jane is in a new group, then john is in it instead of her and it has another name, then it is deleted
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    chai.expect([await getNames(objs.jane), await getNames(john)]).to.deep.equal([['Chess'], []]);
    await GroupsRest.put(chess, { name: 'Chess club', students: [{ id: john }] }, _ctx);
    chai.expect([await getNames(objs.jane), await getNames(john)]).to.deep.equal([[], ['Chess club']]);
    await GroupsRest.delete(chess, _ctx);
    chai.expect([await getNames(objs.jane), await getNames(john)]).to.deep.equal([[], []]);

    chai.expect(spy.callCount).to.equal(0);
    restore();
  }).timeout(20000);

  /**
   * the schedules were changed while the students, professors and groups services were stopped, and the notifications
   * could not be saved: the resync of the school updates their schedules, also of the ones that joined or left them
   */
  it('should update the schedules of the students, professors and groups', async () => {
    const targets = await addTargets();
    const algebra = await postSchedule('Algebra', getLists(targets, [0]));
    const geometry = await postSchedule('Geometry', getLists(targets, [0]));
    const logic = await postSchedule('Logic', getLists(targets, [0, 1]));

    // algebra has the second ones instead of the first ones, geometry has another name, logic is deleted, statistics is
    // new
    const restore = await loseNotifications(['students', 'professors', 'groups'], true);
    await SchedulesRest.put(algebra, getLists(targets, [1]), _ctx);
    await SchedulesRest.put(geometry, { name: 'Trigonometry' }, _ctx);
    await SchedulesRest.delete(logic, _ctx);
    await postSchedule('Statistics', getLists(targets, [0, 1]));
    restore();
    await expectSchedules(targets, ['Algebra', 'Geometry', 'Logic'], ['Logic']);

    // resync
    const { job } = await resyncSchool();
    chai.expect(job.state).to.equal('success');
    await expectSchedules(targets, ['Statistics', 'Trigonometry'], ['Algebra', 'Statistics']);

    // the references are the ones of a notification: the class of the schedule, its version
    const rAlgebra = await SchedulesRest.getOne(algebra, null, _ctx);
    const before = await getSchedules(targets);
    for (const name of ['students', 'professors', 'groups']) {
      const reference = before[name][1].find(({ id }) => id === algebra);
      chai.expect(reference.class, name).to.deep.equal(rAlgebra.value.class);
      chai.expect(reference.modifiedCount, name).to.equal(rAlgebra.value.modifiedCount);
    }

    // the next one changes nothing
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    chai.expect(await getSchedules(targets)).to.deep.equal(before);
  }).timeout(20000);

  /**
   * only the notifications of some schedules were lost, and they were saved: the students, professors and groups of
   * these schedules are updated later
   */
  it('should update later the schedules whose notifications were lost', async () => {
    const targets = await addTargets();
    const algebra = await postSchedule('Algebra', getLists(targets, [0]));
    const logic = await postSchedule('Logic', getLists(targets, [0, 1]));

    // algebra has another name, and the second ones instead of the first ones; logic is deleted; statistics is new
    const names = ['students', 'professors', 'groups'];
    const restore = await loseNotifications(names);
    await SchedulesRest.put(algebra, { name: 'Linear algebra', ...getLists(targets, [1]) }, _ctx);
    await SchedulesRest.delete(logic, _ctx);
    const statistics = await postSchedule('Statistics', getLists(targets, [0]));
    restore();
    const savedIDs = [algebra, logic, statistics];
    const saved = names.flatMap((name) => savedIDs.map((id) => `schedules ${name} ${id}`)).sort();
    chai.expect(await getSaved()).to.deep.equal(saved);

    // notified again
    chai.expect((await notifyAllTargetServices()).value).to.equal(3);
    await waitForResync(); // the students of the changed groups are updated right after it
    await expectSchedules(targets, ['Statistics'], ['Linear algebra']);
  }).timeout(20000);

  /**
   * a student, a professor and a group leave a schedule after the resync has read it: the notification deletes it from
   * them, and the resync does not add it back
   */
  it('should not add back a schedule that was just left', async () => {
    // each service has its own schedule: another change of the same one would repair it
    const targets = await addTargets();
    const { students, professors, groups } = getLists(targets, [0]);
    const none = getLists(targets, []);
    const schedulesIDs = {
      students: await postSchedule('Algebra', { ...none, students }),
      professors: await postSchedule('Geometry', { ...none, professors }),
      groups: await postSchedule('Logic', { ...none, groups }),
    };

    // they leave it right after their service has read the schedules
    // example: the students service asks for the ids of the students (students.id), then algebra has no students
    const { enumAll } = RestCommsUtils;
    const left = [];
    const stub = sinon.stub(RestCommsUtils, 'enumAll').callsFake(async (serviceName, query, ...args) => {
      const r = await enumAll(serviceName, query, ...args);
      const name = ['students', 'professors', 'groups'].find((field) => query.endsWith(`,${field}.id`));
      if (serviceName === SchedulesRest.Constants.ServiceName && !left.includes(name)) {
        left.push(name);
        const schedule = r.value.find(({ id }) => id === schedulesIDs[name]);
        chai.expect(schedule[name], name).to.deep.equal([{ id: targets[name][0] }]);
        await SchedulesRest.put(schedule.id, { [name]: [] }, _ctx);
      }
      return r;
    });
    await waitForResync(); // the students of the groups of the new schedules
    const { job } = await resyncSchool();
    stub.restore();

    chai.expect(job.state).to.equal('success');
    chai.expect(left.sort()).to.deep.equal(['groups', 'professors', 'students']);
    await expectSchedules(targets, [], []);
  }).timeout(20000);

  /**
   * very many objects can have a class: its change is not notified, the resync service calls the services that have it
   * right after the request; the changed schedules are notified, or given to the resync service too when they are many
   */
  it('should update the changes of a class right after the request', async () => {
    const math = await addMathSchedules();
    const { notification } = RestCommsUtils;
    const notified = [];
    sinon.stub(RestCommsUtils, 'notification').callsFake(async (name, info, ...args) => {
      notified.push(`${info.serviceName} ${name.replace('-internal', '')}`);
      return await notification(name, info, ...args);
    });

    // renamed: the timer does nothing here
    chai.expect((await ClassesRest.put(objs.math, { name: 'Mathematics' }, _ctx)).status).to.equal(200);
    await TestsUtils.waitUntil(async () => await expectMath(math, { name: 'Mathematics' }));
    chai.expect(notified).to.have.members(['schedules students', 'schedules professors', 'schedules groups']);

    // renamed, and its 2 schedules are many
    sinon.stub(ResyncConstants.Limits, 'MaxNotifiedObjs').value(1);
    notified.length = 0;
    chai.expect((await ClassesRest.put(objs.math, { name: 'Calculus' }, _ctx)).status).to.equal(200);
    await TestsUtils.waitUntil(async () => await expectMath(math, { name: 'Calculus' }));

    // deleted: jane and emily lose it, the schedules keep it marked deleted
    chai.expect((await ClassesRest.delete(objs.math, _ctx)).status).to.equal(200);
    const deletedMath = { name: 'Calculus', status: 'deleted' };
    await TestsUtils.waitUntil(async () => await expectMath(math, deletedMath, []));
    chai.expect(notified).to.deep.equal([]);
    await TestsUtils.waitUntil(async () => chai.expect(await getSaved()).to.deep.equal([]));
  }).timeout(20000);

  /**
   * the changes of the classes could not be given to the resync service, and the other services were stopped: the
   * resync of the school updates them
   */
  it('should update the classes of the students, professors and schedules', async () => {
    const math = await addMathSchedules();
    const names = ['students', 'professors', 'schedules'];

    // renamed
    const restore = await loseNotifications(names, true);
    await ClassesRest.put(objs.math, { name: 'Mathematics' }, _ctx);
    restore();
    chai.expect(await getSaved()).to.deep.equal([]);
    await expectMath(math, { name: 'Math' });
    chai.expect((await resyncSchool()).job.state).to.equal('success');
    await TestsUtils.waitUntil(async () => await expectMath(math, { name: 'Mathematics' }));

    // deleted
    const restoreAgain = await loseNotifications(names, true);
    await ClassesRest.delete(objs.math, _ctx);
    restoreAgain();
    await expectMath(math, { name: 'Mathematics' });
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    const deletedMath = { name: 'Mathematics', status: 'deleted' };
    await TestsUtils.waitUntil(async () => await expectMath(math, deletedMath, []));

    // the next one changes nothing
    const getAll = async () => [await getStudent(objs.jane), await getSchedules(math.targets)];
    const before = await getAll();
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    chai.expect(await getAll()).to.deep.equal(before);
  }).timeout(20000);

  /**
   * the locations were changed while the schedules service was stopped: a renamed one is updated in each time of the
   * schedules that has it, a deleted one stays there, marked deleted; first by the saved notifications, then, when they
   * could not be saved, by the resync of the school
   */
  it('should update the locations of the schedules', async () => {
    const postLocation = async (name) =>
      (await LocationsRest.post({ name, address: 'Main street', status: 'active' }, _ctx)).value.id;
    const time = { timestamp: new Date().toISOString(), frequency: 'weekly' };
    const nobody = { students: [], professors: [], groups: [] };

    for (const isSaveLost of [false, true]) {
      // a schedule on three days, in two rooms, and another one
      const roomA = await postLocation(`Room A ${isSaveLost}`);
      const roomB = await postLocation(`Room B ${isSaveLost}`);
      const getInfo = (rooms) => ({ ...nobody, schedules: rooms.map((location) => ({ ...time, location })) });
      const algebra = await postSchedule(`Algebra ${isSaveLost}`, getInfo([roomA, roomB, roomA]));
      const geometry = await postSchedule(`Geometry ${isSaveLost}`, getInfo([roomB]));
      const getLocations = async (id) => {
        const { schedules } = (await SchedulesRest.getOne(id, null, _ctx)).value;
        return schedules.map(({ location }) => `${location.name}, ${location.address}, ${location.status}`);
      };
      // the room A is renamed, the room B is deleted
      const restore = await loseNotifications(['schedules'], isSaveLost);
      await LocationsRest.put(roomA, { name: `Hall ${isSaveLost}` }, _ctx);
      await LocationsRest.delete(roomB, _ctx);
      restore();
      const room = `Room B ${isSaveLost}, Main street`;
      chai.expect(await getLocations(geometry)).to.deep.equal([`${room}, active`]);

      await updateLater(isSaveLost);
      const hall = `Hall ${isSaveLost}, Main street, active`;
      chai.expect(await getLocations(algebra)).to.deep.equal([hall, `${room}, deleted`, hall]);
      chai.expect(await getLocations(geometry)).to.deep.equal([`${room}, deleted`]);

      // the next one changes nothing
      const before = [await getOneSchedule(algebra), await getOneSchedule(geometry)];
      chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
      chai.expect([await getOneSchedule(algebra), await getOneSchedule(geometry)]).to.deep.equal(before);
    }
  }).timeout(20000);

  /**
   * the professors, groups and students were changed while the schedules service was stopped: the renamed ones are
   * updated in the schedules that have them, the deleted ones are removed; first by the saved notifications, then, when
   * they could not be saved, by the resync of the school
   */
  it('should update the professors, groups and students of the schedules', async () => {
    for (const isSaveLost of [false, true]) {
      const postUser = async (name, role) => {
        const roles = [{ id: schoolID, roles: [role] }];
        const email = `${name}.${isSaveLost}@testdomain.test`;
        return (await UsersRest.post({ email, name, schools: roles }, _ctx)).value.id;
      };
      const postGroup = async (name, studentID) =>
        (await GroupsRest.post({ name: `${name} ${isSaveLost}`, students: [{ id: studentID }] }, _ctx)).value.id;
      const [mary, paul] = [await postUser('mary', 'student'), await postUser('paul', 'student')];
      const [emily, oliver] = [await postUser('emily', 'professor'), await postUser('oliver', 'professor')];
      const [chess, music] = [await postGroup('Chess', mary), await postGroup('Music', mary)];

      // a schedule with all of them, and one only with the ones that are deleted
      const getList = (...ids) => ids.map((id) => ({ id }));
      const algebra = await postSchedule(`Algebra ${isSaveLost}`, {
        professors: getList(emily, oliver),
        groups: getList(chess, music),
        students: getList(mary, paul),
      });
      const geometry = await postSchedule(`Geometry ${isSaveLost}`, {
        professors: getList(oliver),
        groups: getList(music),
        students: getList(paul),
      });
      const getNames = async (id) => {
        const { professors, groups, students } = await getOneSchedule(id);
        return {
          professors: professors.map(({ user }) => user.name),
          groups: groups.map((group) => [group.name, group.students]), // it does not have the students of a group
          students: students.map(({ user }) => user.name),
        };
      };

      // the first ones are renamed (the group also has another student), the second ones are deleted: their users never
      // logged in, so nothing is left of them
      const restore = await loseNotifications(['schedules'], isSaveLost);
      const rename = async (id, name) => await UsersRest.put(id, { name }, { ..._ctx, userID: id, username: name });
      await rename(mary, 'maria');
      await rename(emily, 'emilia');
      await GroupsRest.put(chess, { name: `Go ${isSaveLost}`, students: getList(objs.jane) }, _ctx);
      const removeRole = async (id, role) =>
        await UsersRest.patchSchool(id, { remove: { schools: [{ id: schoolID, roles: [role] }] } }, _ctx);
      await removeRole(paul, 'student');
      await removeRole(oliver, 'professor');
      await GroupsRest.delete(music, _ctx);
      restore();
      chai.expect((await getNames(algebra)).groups[0]).to.deep.equal([`Chess ${isSaveLost}`, undefined]);

      await updateLater(isSaveLost);
      const updated = { professors: ['emilia'], groups: [[`Go ${isSaveLost}`, undefined]], students: ['maria'] };
      chai.expect(await getNames(algebra)).to.deep.equal(updated);
      chai.expect(await getNames(geometry)).to.deep.equal({ professors: [], groups: [], students: [] });

      // the next one changes nothing
      const before = [await getOneSchedule(algebra), await getOneSchedule(geometry)];
      chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
      chai.expect([await getOneSchedule(algebra), await getOneSchedule(geometry)]).to.deep.equal(before);
    }
  }).timeout(20000);

  /**
   * a person deleted the account and is invited again: its trace gets the new id while the schedules service was
   * stopped; the schedules keep the person, with the new id
   */
  it('should keep in the schedules a student and a professor that got another id', async () => {
    const cases = [
      { role: 'student', name: 'students', rest: StudentsRest },
      { role: 'professor', name: 'professors', rest: ProfessorsRest },
    ];
    for (const isSaveLost of [false, true]) {
      for (const { role, name, rest } of cases) {
        const email = `mary.${role}.${isSaveLost}@testdomain.test`;
        const roles = [{ id: schoolID, roles: [role] }];
        const { id } = (await UsersRest.post({ email, name: 'mary', schools: roles }, _ctx)).value;
        await UsersRest.activate(id, _ctx);
        const nobody = { students: [], professors: [], groups: [] };
        const schedule = await postSchedule(`Algebra ${role} ${isSaveLost}`, { ...nobody, [name]: [{ id }] });
        await UsersRest.delete(id, _ctx);

        const restore = await loseNotifications(['schedules'], isSaveLost);
        const userID = `new.${role}.${isSaveLost}`;
        chai.expect((await rest.relinkTraces({ email, userID }, _ctx)).value).to.deep.equal([id]);
        restore();
        chai.expect((await getOneSchedule(schedule))[name][0].id).to.equal(id);

        await updateLater(isSaveLost);
        const list = (await getOneSchedule(schedule))[name];
        chai
          .expect(list.map((item) => [item.id, item.user.id, item.user.name]))
          .to.deep.equal([[userID, userID, 'mary']]);
      }
    }
  }).timeout(20000);

  /**
   * the students were changed while the groups service was stopped: one is renamed, one is deleted, and one that
   * deleted the account is invited again with another id; the groups follow
   */
  it('should update the students of the groups', async () => {
    for (const isSaveLost of [false, true]) {
      const getEmail = (name) => `${name}.${isSaveLost}@testdomain.test`;
      const postStudent = async (name) => {
        const roles = [{ id: schoolID, roles: ['student'] }];
        return (await UsersRest.post({ email: getEmail(name), name, schools: roles }, _ctx)).value.id;
      };
      const [mary, paul, sara] = [await postStudent('mary'), await postStudent('paul'), await postStudent('sara')];

      // sara deleted the account: the group keeps her trace
      await UsersRest.activate(sara, _ctx);
      const students = [mary, paul, sara].map((id) => ({ id }));
      const group = (await GroupsRest.post({ name: `Chess ${isSaveLost}`, students }, _ctx)).value.id;
      await UsersRest.delete(sara, _ctx);
      const getGroup = async () => (await GroupsRest.getOne(group, null, _ctx)).value;
      const getNames = async () => (await getGroup()).students.map(({ id, user }) => [id, user.id, user.name]);

      // the changes
      const restore = await loseNotifications(['groups'], isSaveLost);
      await UsersRest.put(mary, { name: 'maria' }, { ..._ctx, userID: mary, username: 'maria' });
      const remove = { schools: [{ id: schoolID, roles: ['student'] }] };
      await UsersRest.patchSchool(paul, { remove }, _ctx);
      const newSara = `sara.${isSaveLost}`;
      await StudentsRest.relinkTraces({ email: getEmail('sara'), userID: newSara }, _ctx);
      restore();
      const lost = [
        [mary, mary, 'mary'],
        [paul, paul, 'paul'],
        [sara, sara, 'sara'],
      ];
      chai.expect(await getNames()).to.deep.equal(lost);

      // the group
      await updateLater(isSaveLost);
      const updated = [
        [mary, mary, 'maria'],
        [newSara, newSara, 'sara'],
      ];
      chai.expect(await getNames()).to.deep.equal(updated);

      // the students and the groups reference each other: they do not change each other at every resync
      const getAll = async () => [await getGroup(), await getStudent(mary), await getStudent(newSara)];
      await updateLater(true);
      const before = await getAll();
      await updateLater(true);
      chai.expect(await getAll()).to.deep.equal(before);
    }
  }).timeout(20000);

  /**
   * a schedule has only its groups and the students that are added to it (extra, they can be in its groups too); a
   * student has the schedules of its groups inside these groups, and the ones where it is added
   * a changed schedule is notified to its groups, then the resync service updates the students of these groups, right
   * after the request
   */
  it('should keep the schedules of the groups in their students', async () => {
    const targets = await addTargets();
    const [jane, john] = targets.students;
    const [chess, music] = targets.groups;
    await GroupsRest.put(chess, { students: [{ id: jane }, { id: john }] }, _ctx);

    // algebra has the group chess, and jane also as an extra student
    const lists = { professors: [], groups: [{ id: chess }], students: [{ id: jane }] };
    const algebra = await postSchedule('Algebra', lists);

    /**
     * the schedules of a student: { extra: ['Algebra'], First: ['Algebra'] } added to it, by the group First (chess)
     */
    const getNames = async (id) => {
      await waitForResync();
      const { schedules = [], groups = [] } = await getStudent(id);
      const names = { extra: schedules.map(({ name }) => name) };
      groups.forEach((group) => (names[group.name] = (group.schedules || []).map(({ name }) => name)));
      return names;
    };
    chai.expect(await getNames(jane)).to.deep.equal({ extra: ['Algebra'], First: ['Algebra'] });
    chai.expect(await getNames(john)).to.deep.equal({ extra: [], First: ['Algebra'] });

    // the schedule does not have the students of the group, the group in the student does not have them either
    const [groupOfSchedule] = (await getOneSchedule(algebra)).groups;
    chai
      .expect(groupOfSchedule)
      .to.include({ id: chess, name: 'First' })
      .and.not.have.any.keys('students', 'schedules');
    const [groupOfJohn] = (await getStudent(john)).groups;
    chai.expect(groupOfJohn).to.not.have.property('students');
    chai.expect(groupOfJohn.schedules[0].class).to.include({ id: objs.math, name: 'Math' });

    // it is renamed, then its class
    await SchedulesRest.put(algebra, { name: 'Linear algebra' }, _ctx);
    chai.expect(await getNames(jane)).to.deep.equal({ extra: ['Linear algebra'], First: ['Linear algebra'] });
    chai.expect(await getNames(john)).to.deep.equal({ extra: [], First: ['Linear algebra'] });
    await ClassesRest.put(objs.math, { name: 'Mathematics' }, _ctx);
    await waitForResync();
    chai.expect((await getStudent(john)).groups[0].schedules[0].class.name).to.equal('Mathematics');

    // it has another group instead; john joins this one: he gets it with its schedules
    await SchedulesRest.put(algebra, { groups: [{ id: music }] }, _ctx);
    chai.expect(await getNames(jane)).to.deep.equal({ extra: ['Linear algebra'], First: [] });
    chai.expect(await getNames(john)).to.deep.equal({ extra: [], First: [] });
    await GroupsRest.put(music, { students: [{ id: john }] }, _ctx);
    await waitForResync();
    const joined = (await getStudent(john)).groups.find(({ id }) => id === music);
    chai.expect(joined.schedules.map(({ name }) => name)).to.deep.equal(['Linear algebra']);

    // another change of the group keeps them; the schedule is deleted
    await GroupsRest.put(music, { name: 'Music' }, _ctx);
    chai.expect(await getNames(john)).to.deep.equal({ extra: [], First: [], Music: ['Linear algebra'] });
    await SchedulesRest.delete(algebra, _ctx);
    chai.expect(await getNames(john)).to.deep.equal({ extra: [], First: [], Music: [] });
    chai.expect(await getNames(jane)).to.deep.equal({ extra: [], First: [] });
  }).timeout(20000);

  /**
   * the groups and the schedules that are read together have more students than a database call updates (3 here): all
   * the students are updated, in several calls
   */
  it('should update the students of the groups and of the schedules in several calls', async () => {
    sinon.stub(StudentsConstants, 'ResyncStudentsChunkSize').value(3);
    const roles = [{ id: schoolID, roles: ['student'] }];
    const students = [];
    for (const name of ['mary', 'paul', 'sara', 'john', 'lucy']) {
      const rUser = await UsersRest.post({ email: `${name}@testdomain.test`, name, schools: roles }, _ctx);
      students.push({ id: rUser.value.id });
    }

    // 3 groups with 2, 1 and 2 students, all of them in algebra; geometry and logic have 2 extra students each
    const groups = [];
    for (const [name, list] of [
      ['Chess', students.slice(0, 2)],
      ['Music', students.slice(2, 3)],
      ['Dance', students.slice(3)],
    ]) {
      groups.push({ id: (await GroupsRest.post({ name, students: list }, _ctx)).value.id });
    }
    await postSchedule('Algebra', { professors: [], groups, students: [] });
    await postSchedule('Geometry', { professors: [], groups: [], students: students.slice(0, 2) });
    await postSchedule('Logic', { professors: [], groups: [], students: students.slice(2, 4) });

    // the names of the class in the students: in the schedules of their groups, then in their own schedules
    const getClassNames = async () => {
      const res = [];
      for (const { id } of students) {
        const student = await getStudent(id);
        const all = [...student.groups[0].schedules, ...(student.schedules || [])];
        res.push(all.map((schedule) => schedule.class.name));
      }
      return res;
    };
    const getExpected = (name) => [[name, name], [name, name], [name, name], [name, name], [name]];

    // how many students each call can update
    const spyPut = sinon.spy(DbOpsUtils, 'putManyReferences');
    const getCalls = (fieldName) => {
      const calls = spyPut.args.filter(
        ([config, ref]) => config.serviceName === 'students' && ref.fieldName === fieldName
      );
      return calls.map(([, , referencedObjs]) => referencedObjs.flatMap(({ targetsIDs }) => targetsIDs).length);
    };

    // the class is renamed: the students of the groups are updated by the resync service
    await waitForResync();
    spyPut.resetHistory();
    await ClassesRest.put(objs.math, { name: 'Mathematics' }, _ctx);
    await waitForResync();
    chai.expect(await getClassNames()).to.deep.equal(getExpected('Mathematics'));
    chai.expect(Math.max(...getCalls('groups[]'))).to.be.within(1, 3);

    // the students did not get the change: the resync of the school
    const restore = await loseNotifications(['students'], true);
    await ClassesRest.put(objs.math, { name: 'Maths' }, _ctx);
    restore();
    spyPut.resetHistory();
    await updateLater(true);
    chai.expect(await getClassNames()).to.deep.equal(getExpected('Maths'));
    chai.expect(getCalls('groups[]').slice(0, 2).sort()).to.deep.equal([2, 3]);
    chai.expect(getCalls('schedules[]').slice(0, 2)).to.deep.equal([2, 2]);
  }).timeout(20000);

  /**
   * the schedules were changed while the groups service was stopped, or the resync service was: the students of the
   * groups follow too, and then nothing changes anymore
   */
  it('should update later the schedules of the groups in their students', async () => {
    const targets = await addTargets();
    const [, john] = targets.students;
    const [chess] = targets.groups;
    await GroupsRest.put(chess, { students: [{ id: john }] }, _ctx);
    const lists = { professors: [], groups: [{ id: chess }], students: [] };
    const algebra = await postSchedule('Algebra', lists);
    const geometry = await postSchedule('Geometry', lists);
    await waitForResync();
    const getNames = async () => (await getStudent(john)).groups[0].schedules.map(({ name }) => name);

    // the groups service is stopped; the notifications are saved, or they are not
    for (const [name, isSaveLost] of [
      ['Logic', false],
      ['Statistics', true],
    ]) {
      const before = await getNames();
      const restore = await loseNotifications(['groups'], isSaveLost);
      await SchedulesRest.put(algebra, { name }, _ctx);
      restore();
      chai.expect(await getNames(), name).to.deep.equal(before);
      await updateLater(isSaveLost);
      chai.expect(await getNames(), name).to.deep.equal([name, 'Geometry']);
    }

    // only the resync service is stopped: the group has the change, the students get it with the resync of the school
    const restore = await loseNotifications([], true);
    await SchedulesRest.delete(geometry, _ctx);
    restore();
    const { schedules } = (await GroupsRest.getOne(chess, null, _ctx)).value;
    chai.expect(schedules.map(({ name }) => name)).to.deep.equal(['Statistics']);
    chai.expect(await getNames()).to.deep.equal(['Statistics', 'Geometry']);
    await updateLater(true);
    chai.expect(await getNames()).to.deep.equal(['Statistics']);

    // the next ones change nothing
    const getAll = async () => [
      await getStudent(john),
      (await GroupsRest.getOne(chess, null, _ctx)).value,
      await getOneSchedule(algebra),
    ];
    await updateLater(true);
    const before = await getAll();
    await updateLater(true);
    chai.expect(await getAll()).to.deep.equal(before);
  }).timeout(20000);

  /**
   * a service that was stopped only for a moment: its notification is lost, and the resync service calls it right after
   * the notification is saved, without the timer
   */
  it('should notify again right after the notification is saved', async () => {
    const chess = (await GroupsRest.post({ name: 'Chess', students: [] }, _ctx)).value.id;
    const algebra = await postSchedule('Algebra', { professors: [], groups: [{ id: chess }], students: [] });
    await waitForResync();

    // the notification fails; the timer does not run
    failNotifications(['schedules']);
    const spyTimer = sinon.spy(ResyncService, 'notifyAllTargetServices');
    await GroupsRest.put(chess, { name: 'Chess club' }, _ctx);

    await waitForResync();
    chai.expect((await getOneSchedule(algebra)).groups.map(({ name }) => name)).to.deep.equal(['Chess club']);
    chai.expect(spyTimer.callCount).to.equal(0);
  }).timeout(20000);

  /**
   * a changed school can have very many users: the answer does not wait for them, the resync service calls the users
   * service right after it; the last change wins, also when several come one after the other
   */
  it('should update the users of a changed school', async () => {
    const roles = [{ id: schoolID, roles: ['admin'] }];
    const rJohn = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const ids = [objs.jane, rJohn.value.id];
    const getSchools = async () => (await Promise.all(ids.map((id) => getUser(id)))).map((user) => user.schools[0]);

    const names = Array.from({ length: 8 }, (_, index) => `College ${index + 1}`);
    await Promise.all(names.map((name) => SchoolsRest.put(schoolID, { name }, portalCtx)));
    const { name, modifiedCount } = (await SchoolsRest.getOne(schoolID, null, portalCtx)).value;
    await TestsUtils.waitUntil(async () => {
      const schools = await getSchools();
      schools.forEach((school) => chai.expect(school).to.include({ name, modifiedCount }));
      chai.expect(await getSaved(portalCtx)).to.deep.equal([]);
    });

    // the roles stay, and no job of it is shown in the Jobs page
    chai.expect((await getSchools()).map((school) => school.roles)).to.deep.equal([['student'], ['admin']]);
    chai.expect(await getJobs()).to.deep.equal([]);
  }).timeout(20000);

  /**
   * the change of a school was lost, and could not be saved: the resync of the school updates its users; the users of
   * the other schools are not changed
   */
  it('should update the school of the users', async () => {
    const roles = [{ id: otherSchoolID, roles: ['student'] }];
    const rJohn = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const restore = await loseNotifications(['users'], true);
    await SchoolsRest.put(schoolID, { name: 'GitHub College' }, portalCtx);
    await SchoolsRest.put(otherSchoolID, { name: 'Local College' }, portalCtx);
    restore();
    chai.expect((await getUser(objs.jane)).schools[0].name).to.equal('GitHub University');

    chai.expect((await resyncSchool()).job.state).to.equal('success');
    const { schools } = await getUser(objs.jane);
    chai.expect(schools).to.have.length(1);
    chai.expect(schools[0]).to.deep.include({ name: 'GitHub College', roles: ['student'] });
    chai.expect((await getUser(rJohn.value.id)).schools[0].name).to.equal('Local Highschool');
  }).timeout(20000);

  /**
   * a deleted school has no resync anymore, and its notification could not be saved: the resync of the Portal School
   * removes it from its users, and the users that were invited only to it
   */
  it('should remove a deleted school from the users', async () => {
    const postUser = async (name, schoolsIDs) => {
      const schools = schoolsIDs.map((id) => ({ id, roles: ['student'] }));
      return (await UsersRest.post({ email: `${name}@testdomain.test`, name, schools }, _ctx)).value.id;
    };
    const pending = await postUser('pending', [schoolID]);
    const both = await postUser('both', [schoolID, otherSchoolID]);

    // the Portal School is created when the services start
    const portalSchool = { id: portalID, name: 'Portal School', status: 'active' };
    await (await SchoolsDatabase.collection(_ctx)).insertOne(portalSchool);

    const restore = await loseNotifications(['users'], true);
    await SchoolsRest.delete(schoolID, portalCtx);
    restore();
    chai.expect((await getUser(objs.jane)).schools).to.have.length(1);

    chai.expect((await resyncSchool(portalID)).job.state).to.equal('success');
    chai.expect(await getUser(pending)).to.equal(null);
    chai.expect((await getUser(objs.jane)).schools).to.deep.equal([]);
    chai.expect((await getUser(both)).schools.map(({ id }) => id)).to.deep.equal([otherSchoolID]);

    // the removed users are notified after the services dropped the collections of the school: these do not come back
    await notifyAllTargetServices();
    await ResyncService.resyncAllSchools();
    chai.expect(await getCollections(schoolID)).to.deep.equal([]);
  }).timeout(20000);

  /**
   * a school that was deleted while the other services were stopped: they are notified again later, and drop their
   * collections; the users lose it, and the ones invited only to it are removed; the saved ones are in the Portal
   * School (the ones of the school are dropped with it)
   */
  it('should notify later the delete of a school', async () => {
    const roles = [{ id: schoolID, roles: ['student'] }];
    const rPending = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const restore = await loseNotifications(['users', 'students', 'jobs']);
    const r = await SchoolsRest.delete(schoolID, portalCtx);
    chai.expect(r.status).to.equal(200);

    // they are saved
    const saved = ['jobs', 'students', 'users'].map((name) => `schools ${name} ${schoolID}`);
    chai.expect(await getSaved(portalCtx)).to.deep.equal(saved);
    chai.expect((await getUser(objs.jane)).schools).to.have.length(1);
    chai.expect(await getStudent(objs.jane)).to.not.equal(null);
    restore();

    await notifyAllTargetServices();
    chai.expect(await getSaved(portalCtx)).to.deep.equal([]);
    chai.expect((await getUser(objs.jane)).schools).to.deep.equal([]);
    chai.expect(await getUser(rPending.value.id)).to.equal(null);
    chai.expect(await getStudent(objs.jane)).to.equal(null);

    // the regular work leaves nothing of the school
    await notifyAllTargetServices();
    await ResyncService.resyncAllSchools();
    chai.expect(await getSaved()).to.deep.equal([]);
    chai.expect((await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).value).to.not.include(schoolID);
  }).timeout(20000);

  /**
   * the changes of the schools do not wait for the timer: the users service is called as soon as they are saved; one
   * that is saved meanwhile (the users service is locked by the first one) is done right after it
   */
  it('should notify now the changes of the schools', async () => {
    const { resync } = RestCommsUtils;
    const calls = [];
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      calls.push([name, resyncInfo.referenceServiceName, resyncInfo.referenceIDs]);
      if (calls.length === 1) {
        await SchoolsRest.put(otherSchoolID, { name: 'Local Highschool 2' }, portalCtx);
      }
      return await resync(name, resyncInfo, ctx);
    });

    // the timer does nothing here
    chai.expect((await SchoolsRest.put(schoolID, { name: 'GitHub University 2' }, portalCtx)).status).to.equal(200);
    await TestsUtils.waitUntil(async () => {
      chai.expect(calls).to.have.length(2);
      chai.expect(await getSaved(portalCtx)).to.deep.equal([]);
    });
    stub.restore();
    chai.expect(calls).to.deep.equal([
      ['users-internal', 'schools', [schoolID]],
      ['users-internal', 'schools', [otherSchoolID]],
    ]);
  }).timeout(20000);

  /**
   * a service that still fails keeps its notifications, and each try has a new job; the other ones are done
   */
  it('should keep the notifications of a service that still fails', async () => {
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const restore = await loseNotifications(['students', 'schedules']);
    await GroupsRest.put(chess, { name: 'Chess club' }, _ctx);
    restore();
    const jobsBefore = await getInternalJobs(); // of the new group

    // the students still fail, three times: their notification stays; the schedules are called once
    const watch = watchCalls('students');
    for (const tryCount of [1, 2, 3]) {
      chai.expect((await notifyAllTargetServices()).status, tryCount).to.equal(503);
      chai.expect(await getSaved(), tryCount).to.deep.equal([`groups students ${chess}`]);
    }
    watch.restore();
    const names = watch.calls.map(({ name }) => name);
    chai.expect([...names].sort()).to.deep.equal(['schedules', 'students', 'students', 'students']);
    const getRecord = async (targetServiceName) => {
      return await (await ResyncDatabase.globalCollection(_ctx)).findOne({ schoolID, targetServiceName });
    };
    chai.expect(await getRecord('students')).to.include({ hasNotifications: true, lock: null });
    chai.expect(await getRecord('schedules')).to.include({ hasNotifications: false, lock: null });
    const newJobs = (await getInternalJobs()).slice(jobsBefore.length);
    chai.expect(newJobs).to.deep.equal(names.map(() => 'jobs.resync.notifications'));

    // the students answer
    await notifyAllTargetServices();
    chai.expect(await getSaved()).to.deep.equal([]);
    chai.expect(await getRecord('students')).to.include({ hasNotifications: false, lock: null });
  }).timeout(20000);

  /**
   * a process that stopped in the middle of the notifications: after its lock expired they are done by another one
   */
  it('should notify after a process that stopped in the middle', async () => {
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const restore = await loseNotifications(['students']);
    await GroupsRest.put(chess, { name: 'Chess club' }, _ctx);
    restore();
    chai.expect((await ResyncLocksService.lockForNotifications('students', _ctx)).status).to.equal(200);
    chai.expect((await ResyncService.notifyAllTargetServices()).value).to.equal(0);
    chai.expect(await getSaved()).to.deep.equal([`groups students ${chess}`]);

    await expireLock('students');
    chai.expect((await ResyncService.notifyAllTargetServices()).value).to.equal(1);
    chai.expect(await getSaved()).to.deep.equal([]);
  }).timeout(20000);

  /**
   * a resync of all the references: the notifications that were saved before it are deleted; the ones that are saved
   * meanwhile, for a service that is already done, are sent now
   */
  it('should do the saved notifications with a resync', async () => {
    const chess = (await GroupsRest.post({ name: 'Chess', students: [{ id: objs.jane }] }, _ctx)).value.id;
    const restore = await loseNotifications(['students']);
    await GroupsRest.put(chess, { name: 'Chess club' }, _ctx);
    restore();

    // the group changes again after the resync of the students, and they are not notified this time either
    const stubNotification = failNotifications(['students']);
    const { resync } = RestCommsUtils;
    const calls = [];
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      calls.push([name.replace('-internal', ''), resyncInfo.referenceIDs]);
      if (name === 'groups-internal') {
        await GroupsRest.put(chess, { name: 'Chess team' }, _ctx);
      }
      return await resync(name, resyncInfo, ctx);
    });
    const { job } = await resyncSchool();
    chai.expect(job.state).to.equal('success');
    await waitForResync();
    stub.restore();
    stubNotification.restore();

    // the first change was deleted, the second one was sent
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    const getCalls = (isResync) => calls.filter(([, referenceIDs]) => !referenceIDs === isResync);
    chai.expect(getCalls(true)).to.deep.equal(names.map((name) => [name, undefined]));
    chai.expect(getCalls(false)).to.deep.equal([['students', [chess]]]);
  }).timeout(20000);

  /**
   * a regular resync that fails: the next times only the services that failed, until they succeed; the admins see only
   * the first job
   */
  it('should call again the services that failed in a regular resync', async () => {
    await setResyncTime();
    const collection = await ResyncDatabase.globalCollection(_ctx);

    // the students fail, three times; the others are called only the first time
    const watch = watchCalls('students');
    for (const tryCount of [1, 2, 3]) {
      chai.expect((await ResyncService.resyncAllSchools()).status, tryCount).to.equal(500);
      chai.expect(await getSavedResync(), tryCount).to.deep.equal(['students']);
      const school = await collection.findOne({ id: schoolID });
      chai.expect(school.waitingResyncTimestamp, tryCount).to.not.equal(null);
    }
    watch.restore();
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules', 'students', 'students'];
    chai.expect(watch.calls.map(({ name }) => name)).to.deep.equal(names);

    // they answer: it is done, the next time is in 7 days
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 1 });
    const { lastResyncTimestamp, waitingResyncTimestamp } = await collection.findOne({ id: schoolID });
    chai.expect(waitingResyncTimestamp).to.equal(null);
    chai.expect(await getSavedResync()).to.deep.equal([]);
    chai.expect(Date.now() - new Date(lastResyncTimestamp)).to.be.within(0, 20000);
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });

    // a new job each time
    const internalJobs = [1, 2, 3].map(() => 'jobs.resync.notifications');
    chai.expect(await getInternalJobs()).to.deep.equal(internalJobs);
    chai.expect((await JobsRest.getAll('', _ctx)).value.map(({ state }) => state)).to.deep.equal(['failed']);
  }).timeout(20000);

  /**
   * a resync that an admin asked for and fails: it is not done again, the admin sees it in the job; the regular one of
   * the school does not change
   */
  it('should not do again a resync that an admin asked for', async () => {
    await ResyncSchoolsService.postSchoolResync(schoolID, _ctx);
    const collection = await ResyncDatabase.globalCollection(_ctx);
    const { lastResyncTimestamp } = await collection.findOne({ id: schoolID });

    const watch = watchCalls('students');
    const { job, school } = await resyncSchool();
    chai.expect(job.state).to.equal('failed');
    chai.expect(await getSavedResync()).to.deep.equal([]);
    chai.expect(school.lastResyncTimestamp).to.equal(lastResyncTimestamp);

    await notifyAllTargetServices(); // after the work in progress
    chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });
    watch.restore();
    chai.expect(watch.calls).to.have.length(6);
    chai.expect(await getInternalJobs()).to.deep.equal([]);
  }).timeout(20000);

  /**
   * the job is cancelled in the middle of the resync: it stops there, no other service is asked, and it is not done
   * again; the regular one of the school does not change
   */
  it('should stop the resync when its job is cancelled', async () => {
    await ResyncSchoolsService.postSchoolResync(schoolID, _ctx);
    const collection = await ResyncDatabase.globalCollection(_ctx);
    const { lastResyncTimestamp } = await collection.findOne({ id: schoolID });

    // cancelled when the turn of the students comes
    const { resync } = RestCommsUtils;
    const asked = [];
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      asked.push(name.replace('-internal', ''));
      if (asked.at(-1) === 'students') {
        const rJobs = await JobsRest.getAll('state=inprogress', portalCtx);
        await JobsRest.put(rJobs.value[0].id, { state: 'cancelled' }, portalCtx);
      }
      return await resync(name, resyncInfo, ctx);
    });
    const { job, school } = await resyncSchool();
    stub.restore();

    chai.expect(job.state).to.equal('cancelled');
    chai.expect(asked).to.deep.equal(['users', 'admins', 'professors', 'students']);
    chai.expect(school.lastResyncTimestamp).to.equal(lastResyncTimestamp);
  }).timeout(20000);

  /**
   * the students service is slow, or it hangs: the other services do not wait for it, neither the ones of the same
   * change, nor the ones of the next changes; when it is called again it gets everything that was saved meanwhile
   */
  it('should notify the other services while one of them hangs', async () => {
    const algebra = await postSchedule('Algebra', { professors: [], groups: [], students: [{ id: objs.jane }] });
    const restore = await loseNotifications(['students', 'professors', 'groups']);
    await SchedulesRest.put(algebra, { name: 'Linear algebra' }, _ctx);
    restore();

    // the call of the students does not answer
    const stubNotification = failNotifications(['students', 'professors', 'groups']);
    const { resync } = RestCommsUtils;
    const calls = [];
    let goOn = null;
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      calls.push(name.replace('-internal', ''));
      if (calls.at(-1) === 'students' && !goOn) {
        await new Promise((resolve) => (goOn = resolve));
      }
      return await resync(name, resyncInfo, ctx);
    });
    const works = ResyncService.notifyAllTargetServices();
    const waitForStudents = async (names) => {
      await TestsUtils.waitUntil(async () => {
        chai.expect([...calls].sort()).to.deep.equal(names);
        chai.expect(new Set(await getSaved())).to.deep.equal(new Set([`schedules students ${algebra}`]));
      });
    };
    await waitForStudents(['groups', 'professors', 'students']);

    // the next change: the others are called now
    await SchedulesRest.put(algebra, { name: 'Advanced algebra' }, _ctx);
    await waitForStudents(['groups', 'groups', 'professors', 'professors', 'students']);

    // it answers
    goOn();
    chai.expect(await works).to.deep.equal({ status: 200, value: 3 });
    await waitForResync();
    stub.restore();
    stubNotification.restore();
    chai.expect((await getStudent(objs.jane)).schedules.map(({ name }) => name)).to.deep.equal(['Advanced algebra']);
  }).timeout(20000);

  /**
   * the resync of a school is at the professors: a change is still sent to the other services, the ones that wait for
   * their resync too; the professors get it only after their resync
   */
  it('should notify the other services during a resync', async () => {
    const algebra = await postSchedule('Algebra', { professors: [], groups: [], students: [] });
    await waitForResync();

    const stubNotification = failNotifications(['students', 'professors', 'groups']);
    const { resync } = RestCommsUtils;
    const calls = [];
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (serviceName, resyncInfo, ctx) => {
      const name = serviceName.replace('-internal', '');
      calls.push(`${resyncInfo.referenceIDs ? 'notify' : 'resync'} ${name}`);
      if (calls.at(-1) === 'resync professors') {
        await SchedulesRest.put(algebra, { name: 'Linear algebra' }, _ctx);
        await TestsUtils.waitUntil(async () => {
          chai.expect(await getSaved()).to.deep.equal([`schedules professors ${algebra}`]);
        });
        calls.push('professors go on');
      }
      return await resync(serviceName, resyncInfo, ctx);
    });
    chai.expect((await resyncSchool()).job.state).to.equal('success');
    await waitForResync();
    stub.restore();
    stubNotification.restore();

    const position = calls.indexOf('professors go on');
    chai.expect(calls.slice(0, 3)).to.deep.equal(['resync users', 'resync admins', 'resync professors']);
    chai.expect(calls.slice(3, position)).to.have.members(['notify students', 'notify groups']);
    const next = ['notify professors', 'resync students', 'resync groups', 'resync schedules'];
    chai.expect(calls.slice(position + 1)).to.have.members(next);
  }).timeout(20000);

  /**
   * several processes (pods): only one calls a service of a school; a resync that an admin asks for meanwhile is not
   * refused, it waits for the end of the other work, and a second one is refused
   */
  it('should let only one process call a service of a school', async () => {
    await waitForResync();
    await ResyncLocksService.setHasNotifications('users', _ctx);

    // four of them at the same time
    const lock = async () => await ResyncLocksService.lockForNotifications('users', _ctx);
    const rLocks = await Promise.all([1, 2, 3, 4].map(lock));
    chai.expect(rLocks.map((r) => r.status).sort()).to.deep.equal([200, 409, 409, 409]);
    const lockedUsers = rLocks.find((r) => r.status === 200).value;

    // an admin asks for a resync meanwhile: it waits
    const watch = watchCalls();
    const res = await post(`${ResyncConstants.ApiPath}/${schoolID}`);
    chai.expect(res.status).to.equal(202);
    const refused = await resyncSchool();
    chai.expect(refused.status).to.equal(409);
    chai.expect(refused.body.detail || refused.body.message).to.include('already in progress');
    await new Promise((resolve) => setTimeout(resolve, 100));
    chai.expect(watch.calls).to.deep.equal([]);
    chai.expect((await getJobs()).map(({ state }) => state)).to.deep.equal(['notstarted']);

    // the other work ends: it is done, without the timer
    await ResyncLocksService.unlock(lockedUsers, true, _ctx);
    await waitForResync();
    watch.restore();
    chai.expect(watch.calls).to.have.length(6);
    chai.expect((await getJobs()).map(({ state }) => state)).to.deep.equal(['success']);
    chai.expect((await ResyncLocksService.extendLock(lockedUsers, _ctx)).status).to.equal(409);

    // four resyncs at the same time: only one gets it, the others do not wait
    const lockForResync = async () => await ResyncLocksService.lockForResync('users', _ctx);
    const rResyncs = await Promise.all([1, 2, 3, 4].map(lockForResync));
    chai.expect(rResyncs.map((r) => r.status).sort()).to.deep.equal([200, 409, 409, 409]);
  }).timeout(20000);

  /**
   * a process that stopped in the middle of a resync: after its lock expired another one does the rest, with the same
   * job, also for a resync that an admin asked for; the first one can not go on
   */
  it('should go on with a resync that was stopped in the middle', async () => {
    // the first process hangs at the professors
    const { resync } = RestCommsUtils;
    const asked = [];
    let goOn = null;
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      asked.push(name.replace('-internal', ''));
      if (asked.length === 3) {
        await new Promise((resolve) => (goOn = resolve));
      }
      return await resync(name, resyncInfo, ctx);
    });
    const { body } = await post(`${ResyncConstants.ApiPath}/${schoolID}`);
    await TestsUtils.waitUntil(async () => chai.expect(asked).to.have.length(3));
    chai.expect(await getSavedResync()).to.deep.equal(['professors', 'students', 'groups', 'schedules']);

    // its lock did not expire yet: nothing is done
    chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(0);
    chai.expect(asked).to.have.length(3);

    // another process does the rest
    await expireLock('professors');
    chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(1);
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    chai.expect(asked).to.deep.equal([...names.slice(0, 3), ...names.slice(2)]);
    const job = (await JobsRest.getOne(body.jobID, null, portalCtx)).value;
    chai
      .expect([job.state, job.innerJobs.map(({ state }) => state)])
      .to.deep.equal(['success', names.map(() => 'success')]);

    // the first one goes on: it does not have the professors anymore
    goOn();
    await new Promise((resolve) => setTimeout(resolve, 100));
    stub.restore();
    chai.expect(asked).to.have.length(7);
    chai.expect(await getSavedResync()).to.deep.equal([]);
    chai.expect((await getJobs()).map(({ state }) => state)).to.deep.equal(['success']);
  }).timeout(20000);

  /**
   * the regular resync: each school gets its time, then it is done with a job of the system in the school; the
   * record of a school that does not exist is removed
   */
  it('should resync regularly the schools whose time has come', async () => {
    await ResyncSchoolsService.postSchoolResync('unknown', _ctx);
    const collection = await ResyncDatabase.globalCollection(_ctx);

    // the time of none has come yet
    chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(0);
    const schools = await collection.find({ schoolID: null }).toArray(); // not the records of the services
    chai.expect(schools.map((school) => school.id)).to.include.members([schoolID, otherSchoolID]);
    chai.expect(schools.map((school) => school.id)).to.not.include('unknown');
    for (const { lastResyncTimestamp } of schools) {
      chai.expect(Date.now() - new Date(lastResyncTimestamp)).to.be.within(0, 7 * 24 * 3600 * 1000);
    }

    // the time of one has come
    await setResyncTime();
    chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(1);
    const { lastResyncTimestamp } = await collection.findOne({ id: schoolID });
    chai.expect(Date.now() - new Date(lastResyncTimestamp)).to.be.within(0, 20000);
    const rJobs = await JobsRest.getAll('', _ctx);
    chai.expect(rJobs.value.map((job) => [job.state, job.user.id])).to.deep.equal([['success', 'system']]);

    // done
    chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(0);
  }).timeout(20000);

  /**
   * an unknown school: 404, and it gets no record
   */
  it('should refuse the resync of an unknown school', async () => {
    chai.expect((await resyncSchool('unknown')).status).to.equal(404);
    chai.expect((await ResyncSchoolsService.getAllSchoolsIDs(_ctx)).value).to.not.include('unknown');
  }).timeout(20000);

  /**
   * a portal admin asks for the resync of a school, then opens the Jobs page and refreshes it: the job goes on until
   * 100%, it never goes back, and it ends with all its inner jobs; the school has nothing to update
   */
  it('should show the progress of a resync until its end', async () => {
    const res = await post(`${ResyncConstants.ApiPath}/${schoolID}`);
    chai.expect(res.status).to.equal(202);

    const progress = [];
    await TestsUtils.waitUntil(async () => {
      const [job, ...others] = await getJobs();
      chai.expect([job.id, others]).to.deep.equal([res.body.jobID, []]);
      progress.push(job.percentage);
      chai.expect(job.state).to.equal('success');
    });
    chai.expect(progress).to.deep.equal([...progress].sort((a, b) => a - b));
    chai.expect(progress.at(-1)).to.equal(100);

    const { body: job } = await request('get', `/${res.body.jobID}`);
    const ends = job.innerJobs.map(({ titleID, state, percentage }) => `${titleID} ${state} ${percentage}`);
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    chai.expect(ends).to.deep.equal(names.map((name) => `jobs.resync.${name} success 100`));
  }).timeout(20000);

  /**
   * the job of a school is cancelled from the Jobs page, at the start of any of its services: the answer is a success,
   * everything in it that did not end is cancelled, and the school can be resynced again
   */
  it('should cancel the resync of a school from the Jobs page', async () => {
    const { resync } = RestCommsUtils;
    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    for (const [index, cancelledName] of names.entries()) {
      let rCancel = null;
      const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
        if (name === `${cancelledName}-internal`) {
          const [job] = await getJobs(); // the newest first
          rCancel = await cancelJob(job.id);
        }
        return await resync(name, resyncInfo, ctx);
      });
      const { job } = await resyncSchoolAgain();
      stub.restore();

      const answer = [rCancel.status, rCancel.body.state];
      chai.expect(answer, cancelledName).to.deep.equal([200, 'cancelled']);
      chai.expect(job.state, cancelledName).to.equal('cancelled');
      const states = names.map((name, position) => (position < index ? 'success' : 'cancelled'));
      chai.expect(job.innerJobs.map(({ state }) => state)).to.deep.equal(states);
    }

    // it ended: another one can start
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
  }).timeout(20000);

  /**
   * the Jobs page was read while the job was in progress, and it is not refreshed: the job ends meanwhile, then its
   * cancel is refused, and the job stays as it ended
   */
  it('should refuse the cancel of a resync that has ended', async () => {
    const { job } = await resyncSchool();
    chai.expect(job.state).to.equal('success');

    const res = await cancelJob(job.id);
    chai.expect([res.status, res.body.detail]).to.deep.equal([409, `The job ${job.id} has ended: success`]);
    const [{ state, percentage }] = await getJobs();
    chai.expect([state, percentage]).to.deep.equal(['success', 100]);
  }).timeout(20000);

  /**
   * a portal admin asks for all the schools: they are done one after the other, with only one job, in the Portal School;
   * it has an inner job for each school, with the details of the school in it
   */
  it('should resync all the schools', async () => {
    const watch = watchCalls();
    const job = await resyncAllSchools();
    watch.restore();

    const names = ['users', 'admins', 'professors', 'students', 'groups', 'schedules'];
    chai.expect(watch.calls).to.deep.equal([...names, ...names].map((name) => ({ name })));
    chai.expect([job.state, job.percentage, job.user.id]).to.deep.equal(['success', 100, 'user.id']);

    // the same details for each school as in the job of only one school
    const schoolsJobs = job.innerJobs.map(({ _lang_en, _lang_ro, state }) => [_lang_en.title, _lang_ro.title, state]);
    chai.expect(schoolsJobs).to.have.deep.members([
      ["School 'GitHub University'", "Școala 'GitHub University'", 'success'],
      ["School 'Local Highschool'", "Școala 'Local Highschool'", 'success'],
    ]);
    for (const { innerJobs } of job.innerJobs) {
      const details = innerJobs.map(({ titleID, state, _lang_en }) => [titleID, state, _lang_en.message]);
      chai.expect(details.map(([titleID]) => titleID)).to.deep.equal(names.map((name) => `jobs.resync.${name}`));
      for (const [, state, message] of details) {
        chai.expect([state, message.replace(/\d+/, 'N')]).to.deep.equal(['success', 'Objects updated: N']);
      }
    }

    chai.expect((await JobsRest.getAll('', portalCtx)).value.map(({ id }) => id)).to.deep.equal([job.id]);
    chai.expect((await JobsRest.getAll('', _ctx)).value).to.deep.equal([]); // the admins of a school do not see it
    const rEvents = await EventsRest.getAll('messageID=resync.startall', portalCtx);
    chai.expect(rEvents.value[0]._lang_en.message).to.include("all the schools was started by 'user.email'");

    // the next regular one of each school is in 7 days
    const collection = await ResyncDatabase.globalCollection(_ctx);
    const schools = await collection.find({ id: { $in: [schoolID, otherSchoolID] } }).toArray();
    chai.expect(schools).to.have.length(2);
    for (const { lastResyncTimestamp } of schools) {
      chai.expect(Date.now() - new Date(lastResyncTimestamp)).to.be.within(0, 20000);
    }
  }).timeout(20000);

  /**
   * a service fails in all the schools: their inner jobs show it, the other services are done, and nothing is done
   * again
   */
  it('should tell which schools could not be resynced', async () => {
    const watch = watchCalls('students');
    const job = await resyncAllSchools();
    await waitForResync();
    chai.expect(watch.calls).to.have.length(12);
    chai.expect([job.state, job.innerJobs.map(({ state }) => state)]).to.deep.equal(['failed', ['failed', 'failed']]);
    for (const { innerJobs } of job.innerJobs) {
      const states = innerJobs.map(({ state }) => state);
      chai.expect(states).to.deep.equal(['success', 'success', 'success', 'failed', 'success', 'success']);
    }

    await notifyAllTargetServices();
    await TestsUtils.waitUntil(async () => {
      chai.expect(await ResyncService.resyncAllSchools()).to.deep.equal({ status: 200, value: 0 });
    });
    watch.restore();
    chai.expect(watch.calls).to.have.length(12);
  }).timeout(20000);

  /**
   * a school is deleted while it waits for its turn: its inner job tells it, and the job of all the schools can end
   */
  it('should end the job of a school that is deleted while it waits', async () => {
    const { resync } = RestCommsUtils;
    let deletedID = null;
    const doneIDs = new Set();
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      if (!deletedID && !resyncInfo.referenceServiceName) {
        deletedID = ctx.tenantID === schoolID ? otherSchoolID : schoolID;
        await TestsUtils.waitUntil(async () => {
          chai.expect(await getSavedResync({ ..._ctx, tenantID: deletedID })).to.have.length(6);
        });
        await SchoolsRest.delete(deletedID, portalCtx);
      }
      if (!resyncInfo.referenceServiceName) {
        doneIDs.add(ctx.tenantID);
      }
      return await resync(name, resyncInfo, ctx);
    });
    const job = await resyncAllSchools();
    stub.restore();

    chai.expect(job.state).to.equal('success');
    chai.expect([...doneIDs]).to.deep.equal([deletedID === schoolID ? otherSchoolID : schoolID]);
    const deletedTitle = deletedID === schoolID ? "School 'GitHub University'" : "School 'Local Highschool'";
    for (const { _lang_en, innerJobs } of job.innerJobs) {
      const messages = new Set(innerJobs.map((innerJob) => innerJob._lang_en.message.replace(/\d+/, 'N')));
      const message = _lang_en.title === deletedTitle ? 'The school was deleted' : 'Objects updated: N';
      chai.expect([...messages], _lang_en.title).to.deep.equal([message]);
    }
  }).timeout(20000);

  /**
   * the job of all the schools is cancelled in the middle of a school: the work of the school stops, the next school is
   * not done (its first service refuses the call, because the job has ended); a second one is refused while the first
   * one is in progress
   */
  it('should stop the resync of all the schools when its job is cancelled', async () => {
    const { resync } = RestCommsUtils;
    const asked = [];
    let second = null;
    const stub = sinon.stub(RestCommsUtils, 'resync').callsFake(async (name, resyncInfo, ctx) => {
      asked.push(name.replace('-internal', ''));
      if (asked.at(-1) === 'students' && !second) {
        second = await post(ResyncConstants.ApiPath);
        const rJobs = await JobsRest.getAll('state=inprogress', portalCtx);
        await JobsRest.put(rJobs.value[0].id, { state: 'cancelled' }, portalCtx);
      }
      return await resync(name, resyncInfo, ctx);
    });
    const job = await resyncAllSchools();
    await waitForResync();
    stub.restore();

    chai.expect(job.state).to.equal('cancelled');
    chai.expect(job.innerJobs.map(({ state }) => state)).to.deep.equal(['cancelled', 'cancelled']);
    chai.expect(asked).to.deep.equal(['users', 'admins', 'professors', 'students', 'users']);
    const otherCtx = { ..._ctx, tenantID: otherSchoolID };
    chai.expect([...(await getSavedResync()), ...(await getSavedResync(otherCtx))]).to.deep.equal([]);
    chai.expect(second.status).to.equal(409);

    // it ended: another one can start
    chai.expect((await resyncAllSchools()).state).to.equal('success');
  }).timeout(20000);

  /**
   * a school and its users that are pending (nobody logged in yet) or disabled: no resync makes them active, also not
   * where they are referenced; only a login (or an admin, for a disabled one) does it
   */
  it('should not make active a pending or a disabled school or user', async () => {
    const collections = {
      schools: await SchoolsDatabase.collection(portalCtx),
      users: await UsersDatabase.collection(portalCtx),
      students: await StudentsDatabase.collection(_ctx),
      admins: await AdminsDatabase.collection(_ctx),
    };
    const roles = [{ id: schoolID, roles: ['admin'] }];
    const rJohn = await UsersRest.post({ email: 'john@testdomain.test', name: 'john', schools: roles }, _ctx);
    const john = rJohn.value.id;

    const setStatus = async (status) => {
      await collections.schools.updateOne({ id: schoolID }, { $set: { status } });
      await collections.users.updateMany({}, { $set: { status, 'schools.$[].status': status } });
      await collections.students.updateMany({}, { $set: { 'user.status': status } });
      await collections.admins.updateMany({}, { $set: { 'user.status': status } });
    };
    const getStatuses = async () => {
      const school = await collections.schools.findOne({ id: schoolID });
      const users = await collections.users.find({ id: { $in: [objs.jane, john] } }).toArray();
      const student = await collections.students.findOne({ id: objs.jane });
      const admin = await collections.admins.findOne({ id: john });
      const usersStatuses = users.map((user) => [user.status, user.schools[0].status]).flat();
      return [school.status, ...usersStatuses, student.user.status, admin.user.status];
    };

    for (const status of ['pending', 'disabled']) {
      await setStatus(status);
      const statuses = [1, 2, 3, 4, 5, 6, 7].map(() => status);
      chai.expect(await getStatuses()).to.deep.equal(statuses);

      // asked for the school, and for all the schools
      chai.expect((await resyncSchool()).job.state).to.equal('success');
      chai.expect(await getStatuses(), `one school, ${status}`).to.deep.equal(statuses);
      chai.expect((await resyncAllSchools()).state).to.equal('success');
      chai.expect(await getStatuses(), `all the schools, ${status}`).to.deep.equal(statuses);

      // the regular one
      await setResyncTime();
      await TestsUtils.waitUntil(async () => {
        chai.expect((await ResyncService.resyncAllSchools()).value).to.equal(1); // 0: the one before is just ending
      });
      chai.expect(await getStatuses(), `regular, ${status}`).to.deep.equal(statuses);

      // some lost notifications: the names were changed
      const restore = await loseNotifications(['users', 'students', 'admins']);
      await SchoolsRest.put(schoolID, { name: `University ${status}` }, portalCtx);
      await UsersRest.put(objs.jane, { name: `jane ${status}` }, _ctx);
      await UsersRest.put(john, { name: `john ${status}` }, _ctx);
      restore();
      chai.expect(await getSaved()).to.include(`users students ${objs.jane}`);
      await notifyAllTargetServices();
      await TestsUtils.waitUntil(async () => {
        chai.expect([...(await getSaved()), ...(await getSaved(portalCtx))]).to.deep.equal([]);
      });
      chai.expect(await getStatuses(), `notifications, ${status}`).to.deep.equal(statuses);
    }
  }).timeout(20000);

  // the roles of a school, each one with the service that keeps its users
  const usersRoles = [
    { role: 'student', database: StudentsDatabase },
    { role: 'professor', database: ProfessorsDatabase },
    { role: 'admin', database: AdminsDatabase },
  ];

  const removeRole = async (id, role) => {
    const r = await UsersRest.patchSchool(id, { remove: { schools: [{ id: schoolID, roles: [role] }] } }, _ctx);
    chai.expect(r.status).to.equal(200);
  };

  /**
   * the students, professors and admins missed some changes of their users: a new user, another name, a role that was
   * removed or given again; the groups and the schedules that keep them follow
   */
  it('should update later the students, professors and admins of the users', async () => {
    for (const isSaveLost of [false, true]) {
      // before: the first one of each role is renamed, the second one loses the role, the third one gets it again
      const ids = {};
      for (const { role } of usersRoles) {
        ids[role] = [];
        for (const name of ['renamed', 'removed', 'restored']) {
          ids[role].push(await addUser(`${role}-${name}-${isSaveLost}`, role));
        }
        await removeRole(ids[role][2], role);
      }
      const getObjs = (role) => ids[role].slice(0, 2).map((id) => ({ id }));
      const students = getObjs('student');
      const group = (await GroupsRest.post({ name: `Group ${isSaveLost}`, students }, _ctx)).value.id;
      const algebra = await postSchedule(`Algebra ${isSaveLost}`, {
        students,
        professors: getObjs('professor'),
        groups: [],
      });

      // the changes are lost
      const restore = await loseNotifications(['students', 'professors', 'admins'], isSaveLost);
      for (const { role } of usersRoles) {
        const [renamed, removed, restored] = ids[role];
        chai.expect((await UsersRest.put(renamed, { name: `New ${role}` }, _ctx)).status).to.equal(200);
        await removeRole(removed, role);
        await UsersRest.patchSchool(restored, { add: { schools: [{ id: schoolID, roles: [role] }] } }, _ctx);
        ids[role].push(await addUser(`${role}-added-${isSaveLost}`, role));
      }
      restore();
      const getUsers = async ({ role, database }) => {
        const users = await Promise.all(ids[role].map((id) => getReferencedUser(database, id)));
        return users.map((user) => user && [user.name, user.status]);
      };
      for (const { role, database } of usersRoles) {
        const [renamed, removed, restored, added] = await getUsers({ role, database });
        chai.expect(renamed, role).to.deep.equal([`${role}-renamed-${isSaveLost}`, 'active']);
        chai.expect([removed[1], restored[1], added], role).to.deep.equal(['active', 'removed', null]);
      }

      // they are updated later
      await updateLater(isSaveLost);
      for (const { role, database } of usersRoles) {
        chai.expect(await getUsers({ role, database }), role).to.deep.equal([
          [`New ${role}`, 'active'],
          [`${role}-removed-${isSaveLost}`, 'removed'],
          [`${role}-restored-${isSaveLost}`, 'active'],
          [`${role}-added-${isSaveLost}`, 'active'],
        ]);
      }

      // the group and the schedule that have them follow
      const getStatuses = (list) => Object.fromEntries(list.map(({ id, user }) => [id, [user.name, user.status]]));
      const getExpected = (role) => ({
        [ids[role][0]]: [`New ${role}`, 'active'],
        [ids[role][1]]: [`${role}-removed-${isSaveLost}`, 'removed'],
      });
      const { value: savedGroup } = await GroupsRest.getOne(group, null, _ctx);
      const schedule = await getOneSchedule(algebra);
      chai.expect(getStatuses(savedGroup.students)).to.deep.equal(getExpected('student'));
      chai.expect(getStatuses(schedule.students)).to.deep.equal(getExpected('student'));
      chai.expect(getStatuses(schedule.professors)).to.deep.equal(getExpected('professor'));

      // everything is right now, only the modifiedCount of the group and of the schedule is old in their students and
      // professors (they were just changed); a resync updates it, and the next one writes nothing
      chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
      const saved = await getAllWithUsers();
      chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
      chai.expect(await getAllWithUsers()).to.deep.equal(saved);
    }
  }).timeout(20000);

  /**
   * the accounts were deleted: the ones that logged in are kept as traces or deleted, by the setting of the school; an
   * invitation that was not used leaves nothing
   */
  it('should remove later the students, professors and admins of the deleted users', async () => {
    for (const removedMembers of ['keep', 'delete']) {
      for (const isSaveLost of [false, true]) {
        const settings = { status: 200, value: { removedMembers } };
        const stubSettings = sinon.stub(SchoolsRest, 'getSettings').resolves(settings);
        const ids = {};
        for (const { role } of usersRoles) {
          const email = `${role}-invited@testdomain.test`;
          const schools = [{ id: schoolID, roles: [role] }];
          const rInvited = await UsersRest.post({ email, name: `${role}-invited`, schools }, _ctx);
          ids[role] = [await addUser(`${role}-deleted`, role), rInvited.value.id];
        }
        const students = [{ id: ids.student[0] }];
        const name = `Group ${removedMembers} ${isSaveLost}`;
        const group = (await GroupsRest.post({ name, students }, _ctx)).value.id;

        // the changes are lost
        const restore = await loseNotifications(['students', 'professors', 'admins'], isSaveLost);
        for (const id of Object.values(ids).flat()) {
          chai.expect((await UsersRest.delete(id, _ctx)).status).to.equal(200);
        }
        restore();

        // they are updated later
        await updateLater(isSaveLost);
        const isKept = removedMembers === 'keep';
        for (const { role, database } of usersRoles) {
          const [deleted, invited] = await Promise.all(ids[role].map((id) => getReferencedUser(database, id)));
          chai.expect(deleted?.status, `${role} ${removedMembers}`).to.equal(isKept ? 'deleted' : undefined);
          chai.expect(invited, role).to.equal(null);
        }
        const { value: savedGroup } = await GroupsRest.getOne(group, null, _ctx);
        const statuses = savedGroup.students.map(({ user }) => user.status);
        chai.expect(statuses, removedMembers).to.deep.equal(isKept ? ['deleted'] : []);

        // the traces are not in the way of the next ones
        for (const { role, database } of usersRoles) {
          await (await database.collection(_ctx)).deleteMany({ id: { $in: ids[role] } });
        }
        stubSettings.restore();
      }
    }
  }).timeout(20000);

  /**
   * a renamed school is changed in all its users, that get a higher modifiedCount; their students do not keep the
   * school, so the resync writes none of them (a school can have very many)
   */
  it('should not write the students of a renamed school', async () => {
    const { modifiedCount } = await getUser(objs.jane);
    await SchoolsRest.put(schoolID, { name: 'GitHub College' }, portalCtx);
    await waitForResync();
    chai.expect((await getUser(objs.jane)).modifiedCount).to.equal(modifiedCount + 1);

    const saved = await getAllWithUsers();
    chai.expect((await resyncSchoolAgain()).job.state).to.equal('success');
    chai.expect(await getAllWithUsers()).to.deep.equal(saved);
  }).timeout(20000);

  /**
   * a deleted user, whose login was not removed: nobody can be invited with its email; the login is removed later, with
   * its sessions, and the email can be used again; the logins of the other users stay
   */
  it('should remove later the logins of the deleted users', async () => {
    // it is created when the services start
    const portalSchool = { id: portalID, name: 'Portal School', status: 'active' };
    await (await SchoolsDatabase.collection(_ctx)).insertOne(portalSchool);

    const logins = await UsersAuthDatabase.collection(_ctx);
    const sessions = await UsersAuthSessionsDatabase.collection(_ctx);
    const postLogin = async (name, userID) => {
      const loginInfo = { username: `${name}@testdomain.test`, password: 'Garden#Path42', userID };
      return (await UsersAuthService.post(loginInfo, _ctx)).status;
    };
    const addUserWithLogin = async (name) => {
      const userID = await addUser(name, 'student');
      chai.expect(await postLogin(name, userID), name).to.equal(201);
      const user = { userID, username: `${name}@testdomain.test` };
      const { Session } = UsersAuthConstants.TokenPurpose;
      chai.expect((await UsersAuthSessionsService.create(Session, user, _ctx)).status, name).to.equal(201);
      return userID;
    };
    const david = await addUserWithLogin('david');

    for (const isSaveLost of [false, true]) {
      const emily = await addUserWithLogin('emily');

      // the change is lost
      const restore = await loseNotifications(['users-auth'], isSaveLost);
      chai.expect((await UsersRest.delete(emily, _ctx)).status).to.equal(200);
      restore();
      chai.expect(await postLogin('emily', 'emily2')).to.equal(409);

      // the login is of no school, so it is done in the Portal School
      chai.expect(await getSaved(portalCtx)).to.deep.equal(isSaveLost ? [] : [`users users-auth ${emily}`]);
      if (isSaveLost) {
        chai.expect((await resyncSchool(portalID)).job.state).to.equal('success');
      } else {
        chai.expect((await notifyAllTargetServices()).status).to.equal(200);
        await waitForResync();
      }

      chai.expect(await logins.distinct('userID')).to.deep.equal([david]);
      chai.expect(await sessions.distinct('userID')).to.deep.equal([david]);

      // the email can be used again
      chai.expect(await postLogin('emily', 'emily2')).to.equal(201);
      await logins.deleteMany({ userID: 'emily2' });
    }
  }).timeout(20000);

  /**
   * the Portal School has no students, no classes, ... of its own: only the users and users-auth services are called
   */
  it('should call only the users and users-auth services for the Portal School', async () => {
    // it is created when the services start
    const portalSchool = { id: portalID, name: 'Portal School', status: 'active' };
    await (await SchoolsDatabase.collection(_ctx)).insertOne(portalSchool);

    const { job } = await resyncSchool(portalID);
    const names = job.innerJobs.map((innerJob) => innerJob.titleID);
    chai.expect(names).to.deep.equal(['jobs.resync.users', 'jobs.resync.users-auth']);
    chai.expect(job.state).to.equal('success');
  }).timeout(20000);
});
