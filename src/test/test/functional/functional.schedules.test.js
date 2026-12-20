const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');

const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const LocationsDatabase = require('../../../services/locations/locations.database.js');
const ProfessorsDatabase = require('../../../services/professors/professors.database.js');
const GroupsDatabase = require('../../../services/groups/groups.database.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const EventsDatabase = require('../../../services/events/events.database.js');

const SchedulesConstants = require('../../../services/schedules/schedules.constants.js');
const TestsUtils = require('../../tests.utils.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Schedules Functional', function () {
  let _ctx = { reqID: 'Test-Schedules', tenantID: TestConstants.Schools[0].id, lang: 'en' };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(UsersAuthRest, 'validate').callsFake((objInfo) => {
      console.log(`\nUsersAuthRest.validate called`);
      // the caller is an admin of the school (it sees everything of it)
      const schools = [{ id: _ctx.tenantID, roles: ['admin'] }];
      return { status: 200, value: { userID: 'user.id', username: 'user.email', tenantVerified: true, schools } };
    });
    await TestsUtils.initDatabase(_ctx);
  });

  afterEach(async function () {
    sinon.restore();
    await TestsUtils.cleanupDatabase(_ctx);
  });

  after(async function () {});

  /**
   * getAll with success
   */
  it('should getAll with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      data: [...testSchedules],
      meta: {
        count: testSchedules.length,
        moreThanCount: false,
        limit: 10000,
        skip: 0,
        sort: {
          name: 1,
        },
      },
    });
  }).timeout(10000);

  /**
   * getOne with success
   */
  it('should getOne with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    const testSchedule = testSchedules[0];

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}/${testSchedule.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      ...testSchedule,
    });
  }).timeout(10000);

  /**
   * post fail duplicate name
   */
  it('should post fail duplicate name', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    let testSchedule = _.cloneDeep(testSchedules[0]);

    delete testSchedule.id;
    delete testSchedule.type;
    delete testSchedule._lang_en;

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchedulesConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testSchedule,
        class: testSchedule.class.id,
        schedules: [{ ...testSchedule.schedules[0], location: testSchedule.schedules[0].location.id, id: undefined }],
        professors: [{ id: testSchedule.professors[0].id }],
        groups: [{ id: testSchedule.groups[0].id }],
        students: [{ id: testSchedule.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check: a conflict, with the field that is already used (not the text of the database)
    chai.expect(res.status).to.equal(409);
    chai.expect(res.body.detail).to.equal('"name" is already used');
    chai.expect(JSON.stringify(res.body)).to.not.include('E11000');
  }).timeout(10000);

  /**
   * post with success
   */
  it('should post with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    const testSchedule = _.cloneDeep(testSchedules[0]);

    testSchedule.name = 'new name';
    delete testSchedule.id;
    delete testSchedule.type;
    delete testSchedule._lang_en;
    delete testSchedule.schedules[0].id;

    // check events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check professors before
    let professorsBefore = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors before: ${JSON.stringify(professorsBefore, null, 2)}\n`);
    chai.expect(professorsBefore.schedules.length).to.equal(1);

    // check groups before
    let groupsBefore = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups before: ${JSON.stringify(groupsBefore, null, 2)}\n`);
    chai.expect(groupsBefore.schedules.length).to.equal(1);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.schedules.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchedulesConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testSchedule,
        class: testSchedule.class.id,
        schedules: [{ ...testSchedule.schedules[0], location: testSchedule.schedules[0].location.id }],
        professors: [{ id: testSchedule.professors[0].id }],
        groups: [{ id: testSchedule.groups[0].id }],
        students: [{ id: testSchedule.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(201);
    chai.expect(res.body.id).to.exist;
    chai.expect(res.body.type).to.equal(testSchedules[0].type);
    chai.expect(res.body.status).to.equal(SchedulesConstants.Status.Active);
    chai.expect(res.body.createdTimestamp).to.exist;
    chai.expect(res.body.lastModifiedTimestamp).to.exist;

    // after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check professors after
    let professorsAfter = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors after: ${JSON.stringify(professorsAfter, null, 2)}\n`);
    chai.expect(professorsAfter.schedules.length).to.equal(2);

    // check groups after
    let groupsAfter = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups after: ${JSON.stringify(groupsAfter, null, 2)}\n`);
    chai.expect(groupsAfter.schedules.length).to.equal(2);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.schedules.length).to.equal(2);

    // do a get
    testSchedule.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}/${testSchedule.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    testSchedule.schedules[0].id = res.body.schedules[0].id;

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.include({
      ...testSchedule,
      groups: [
        {
          ...testSchedule.groups[0],
          students: [
            {
              id: 'user1',
              user: {
                id: 'user1',
                name: 'Big Ben',
                type: 'user',
                status: 'active',
                email: 'big.ben@testdomain.test',
              },
              type: 'student',
            },
          ],
        },
      ],
    });
    chai.expect(res.body._lang_en).to.exist;
    chai.expect(res.body._lang_ro).to.exist;
  }).timeout(10000);

  /**
   * delete with success
   */
  it('should delete with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    const testSchedule = testSchedules[0];
    const testScheduleID = testSchedule.id;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check professors before
    let professorsBefore = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors before: ${JSON.stringify(professorsBefore, null, 2)}\n`);
    chai.expect(professorsBefore.schedules.length).to.equal(1);

    // check groups before
    let groupsBefore = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups before: ${JSON.stringify(groupsBefore, null, 2)}\n`);
    chai.expect(groupsBefore.schedules.length).to.equal(1);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.schedules.length).to.equal(1);

    // call
    res = await supertest(TestConstants.WebServer)
      .delete(`${SchedulesConstants.ApiPath}/${testScheduleID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testScheduleID);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check professors after
    let professorsAfter = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors after: ${JSON.stringify(professorsAfter, null, 2)}\n`);
    chai.expect(professorsAfter.schedules.length).to.equal(0);

    // check groups after
    let groupsAfter = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups after: ${JSON.stringify(groupsAfter, null, 2)}\n`);
    chai.expect(groupsAfter.schedules.length).to.equal(0);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.schedules.length).to.equal(0);

    // do a get
    testSchedule.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}/${testSchedule.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(404);
    chai.expect(res.body.message).to.include('Not found');
  }).timeout(10000);

  /**
   * put with success
   */
  it('should put with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    const testSchedule = _.cloneDeep(testSchedules[0]);
    const testScheduleID = testSchedule.id;

    testSchedule.name = 'new name';
    delete testSchedule.id;
    delete testSchedule.class;
    delete testSchedule.type;
    delete testSchedule._lang_en;
    delete testSchedule.schedules[0].id;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check professors before
    let professorsBefore = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors before: ${JSON.stringify(professorsBefore, null, 2)}\n`);
    chai.expect(professorsBefore.schedules.length).to.equal(1);

    // check groups before
    let groupsBefore = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups before: ${JSON.stringify(groupsBefore, null, 2)}\n`);
    chai.expect(groupsBefore.schedules.length).to.equal(1);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.schedules.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${SchedulesConstants.ApiPath}/${testScheduleID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testSchedule,
        schedules: [{ ...testSchedule.schedules[0], location: testSchedule.schedules[0].location.id }],
        professors: [{ id: testSchedule.professors[0].id }],
        groups: [{ id: testSchedule.groups[0].id }],
        students: [{ id: testSchedule.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testScheduleID);
    chai.expect(res.body.name).to.equal(testSchedule.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check professors after
    let professorsAfter = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors after: ${JSON.stringify(professorsAfter, null, 2)}\n`);
    chai.expect(professorsAfter.schedules.length).to.equal(1);

    // check groups after
    let groupsAfter = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups after: ${JSON.stringify(groupsAfter, null, 2)}\n`);
    chai.expect(groupsAfter.schedules.length).to.equal(1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.schedules.length).to.equal(1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}/${testScheduleID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testScheduleID);
    chai.expect(res.body.name).to.equal(testSchedule.name);
  }).timeout(10000);

  /**
   * patch with success
   */
  it('should patch with success', async () => {
    const testSchedules = _.cloneDeep(TestConstants.Schedules);
    const testSchedule = testSchedules[0];
    const testScheduleID = testSchedule.id;

    testSchedule.name = 'new name';
    delete testSchedule.id;
    delete testSchedule.class;
    delete testSchedule.type;
    delete testSchedule._lang_en;
    delete testSchedule.schedules[0].id;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check professors before
    let professorsBefore = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors before: ${JSON.stringify(professorsBefore, null, 2)}\n`);
    chai.expect(professorsBefore.schedules.length).to.equal(1);

    // check groups before
    let groupsBefore = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups before: ${JSON.stringify(groupsBefore, null, 2)}\n`);
    chai.expect(groupsBefore.schedules.length).to.equal(1);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.schedules.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${SchedulesConstants.ApiPath}/${testScheduleID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        set: {
          ...testSchedule,
          schedules: [{ ...testSchedule.schedules[0], location: testSchedule.schedules[0].location.id }],
          professors: [{ id: testSchedule.professors[0].id }],
          groups: [{ id: testSchedule.groups[0].id }],
          students: [{ id: testSchedule.students[0].id }],
        },
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testScheduleID);
    chai.expect(res.body.name).to.equal(testSchedule.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check professors after
    let professorsAfter = await (
      await ProfessorsDatabase.collection(_ctx)
    ).findOne({ id: testSchedule.professors[0].id });
    console.log(`\nProfessors after: ${JSON.stringify(professorsAfter, null, 2)}\n`);
    chai.expect(professorsAfter.schedules.length).to.equal(1);

    // check groups after
    let groupsAfter = await (await GroupsDatabase.collection(_ctx)).findOne({ id: testSchedule.groups[0].id });
    console.log(`\nGroups after: ${JSON.stringify(groupsAfter, null, 2)}\n`);
    chai.expect(groupsAfter.schedules.length).to.equal(1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testSchedule.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.schedules.length).to.equal(1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${SchedulesConstants.ApiPath}/${testScheduleID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testScheduleID);
    chai.expect(res.body.name).to.equal(testSchedule.name);
  }).timeout(10000);

  /**
   * the students that a professor sees follow the schedules and the groups, at once: the ones that are in its schedules,
   * or in a group of them (the student user1 is in group1, and extra in schedule1; the professor user2 is in schedule1)
   */
  it('should show to a professor the students of its schedules', async () => {
    const studentsPath = '/api/v1/students';
    const schedulePath = '/api/v1/schedules/schedule1';
    const groupPath = '/api/v1/groups/group1';
    const student = { students: [{ id: 'user1' }] };
    const group = { groups: [{ id: 'group1' }] };
    const professor = { professors: [{ id: 'user2' }] };

    // stub: the caller has this role in the school
    const setCaller = (userID, role) => {
      const schools = [{ id: _ctx.tenantID, roles: [role] }];
      const value = { userID, username: 'user.email', tenantVerified: true, schools };
      UsersAuthRest.validate.callsFake(() => ({ status: 200, value }));
    };

    // the ids of the students that the professor sees, and the count of its list
    const getSeen = async () => {
      setCaller('user2', 'professor');
      const res = await supertest(TestConstants.WebServer)
        .get(studentsPath)
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer);
      chai.expect(res.status).to.equal(200);
      return { ids: res.body.data.map((item) => item.id), count: res.body.meta.count };
    };

    // a change made by the admin
    const change = async (path, patchInfo) => {
      setCaller('user.id', 'admin');
      const res = await supertest(TestConstants.WebServer)
        .patch(path)
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer)
        .send(patchInfo);
      chai.expect(res.status).to.equal(200);
    };

    const seen = { ids: ['user1'], count: 1 };
    const none = { ids: [], count: 0 };

    // in the schedule (extra), and in its group
    chai.expect(await getSeen()).to.deep.equal(seen);

    // only in the group of the schedule, then the group is not in the schedule, and it is again
    await change(schedulePath, { remove: student });
    chai.expect(await getSeen()).to.deep.equal(seen);
    await change(schedulePath, { remove: group });
    chai.expect(await getSeen()).to.deep.equal(none);
    await change(schedulePath, { add: group });
    chai.expect(await getSeen()).to.deep.equal(seen);

    // not in the group, then in it again
    await change(groupPath, { remove: student });
    chai.expect(await getSeen()).to.deep.equal(none);
    await change(groupPath, { add: student });
    chai.expect(await getSeen()).to.deep.equal(seen);

    // only in the schedule (extra)
    await change(schedulePath, { remove: group, add: student });
    chai.expect(await getSeen()).to.deep.equal(seen);

    // the professor is not in the schedule
    await change(schedulePath, { remove: professor });
    chai.expect(await getSeen()).to.deep.equal(none);
  }).timeout(10000);

  /**
   * the professors that a student sees follow its schedules: the ones where it is added (extra), or one of its groups is,
   * without their emails (the student user1 is in group1, and extra in schedule1; the professor user2 is in schedule1)
   */
  it('should show to a student the professors of its schedules', async () => {
    const schedulePath = '/api/v1/schedules/schedule1';
    const student = { students: [{ id: 'user1' }] };
    const group = { groups: [{ id: 'group1' }] };

    // stub: the caller has this role in the school
    const setCaller = (userID, role) => {
      const schools = [{ id: _ctx.tenantID, roles: [role] }];
      const value = { userID, username: 'user.email', tenantVerified: true, schools };
      UsersAuthRest.validate.callsFake(() => ({ status: 200, value }));
    };

    // the professors that the student sees: their ids, if one has an email, and the count of the list
    const getSeen = async () => {
      setCaller('user1', 'student');
      const res = await supertest(TestConstants.WebServer)
        .get('/api/v1/professors')
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer);
      chai.expect(res.status).to.equal(200);
      const hasEmails = res.body.data.some((item) => item.user?.email);
      return { ids: res.body.data.map((item) => item.id), hasEmails, count: res.body.meta.count };
    };

    // a change of the schedule made by the admin
    const change = async (patchInfo) => {
      setCaller('user.id', 'admin');
      const res = await supertest(TestConstants.WebServer)
        .patch(schedulePath)
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer)
        .send(patchInfo);
      chai.expect(res.status).to.equal(200);
    };

    const seen = { ids: ['user2'], hasEmails: false, count: 1 };
    const none = { ids: [], hasEmails: false, count: 0 };

    // added to the schedule, and by its group
    chai.expect(await getSeen()).to.deep.equal(seen);

    // only by its group, then not at all, then only added
    await change({ remove: student });
    chai.expect(await getSeen()).to.deep.equal(seen);
    await change({ remove: group });
    chai.expect(await getSeen()).to.deep.equal(none);
    await change({ add: student });
    chai.expect(await getSeen()).to.deep.equal(seen);
  }).timeout(10000);

  /**
   * the groups that a professor sees follow its schedules, with all their students and their emails (the group group1 is
   * in schedule1, the professor user2 is in schedule1)
   */
  it('should show to a professor the groups of its schedules', async () => {
    // stub: the caller has this role in the school
    const setCaller = (userID, role) => {
      const schools = [{ id: _ctx.tenantID, roles: [role] }];
      const value = { userID, username: 'user.email', tenantVerified: true, schools };
      UsersAuthRest.validate.callsFake(() => ({ status: 200, value }));
    };

    // the groups that the professor sees
    const getGroups = async () => {
      setCaller('user2', 'professor');
      const res = await supertest(TestConstants.WebServer)
        .get('/api/v1/groups')
        .set('x-tenant-id', _ctx.tenantID)
        .set('Origin', TestConstants.WebServer);
      chai.expect(res.status).to.equal(200);
      return res.body.data;
    };

    // the group of its schedule, with its student and its email
    const groups = await getGroups();
    chai.expect(groups.map((item) => item.id)).to.deep.equal(['group1']);
    chai.expect(groups[0].students.map((item) => item.user.email)).to.deep.equal(['big.ben@testdomain.test']);

    // the group is not in its schedule anymore
    setCaller('user.id', 'admin');
    const res = await supertest(TestConstants.WebServer)
      .patch('/api/v1/schedules/schedule1')
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ remove: { groups: [{ id: 'group1' }] } });
    chai.expect(res.status).to.equal(200);
    chai.expect(await getGroups()).to.deep.equal([]);
  }).timeout(10000);
});
