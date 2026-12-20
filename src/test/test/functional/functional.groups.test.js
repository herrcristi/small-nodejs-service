const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');

const GroupsDatabase = require('../../../services/groups/groups.database.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');
const EventsDatabase = require('../../../services/events/events.database.js');

const GroupsConstants = require('../../../services/groups/groups.constants.js');
const TestsUtils = require('../../tests.utils.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Groups Functional', function () {
  let _ctx = { reqID: 'Test-Groups', tenantID: TestConstants.Schools[0].id, lang: 'en' };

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
    const testGroups = _.cloneDeep(TestConstants.Groups);

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      data: [...testGroups],
      meta: {
        count: testGroups.length,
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
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = testGroups[0];

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroup.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({
      ...testGroup,
    });
  }).timeout(10000);

  /**
   * post fail duplicate name
   */
  it('should post fail duplicate name', async () => {
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = _.cloneDeep(testGroups[0]);

    delete testGroup.id;
    delete testGroup.type;
    delete testGroup.schedules;
    delete testGroup._lang_en;
    testGroup.students = [{ id: testGroup.students[0].id }];

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${GroupsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testGroup });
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
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = _.cloneDeep(testGroups[0]);

    testGroup.name = 'new name';
    delete testGroup.id;
    delete testGroup.type;
    delete testGroup.schedules;
    delete testGroup._lang_en;

    // check events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.groups.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${GroupsConstants.ApiPath}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testGroup,
        students: [{ id: testGroup.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(201);
    chai.expect(res.body.id).to.exist;
    chai.expect(res.body.type).to.equal(testGroups[0].type);
    chai.expect(res.body.status).to.equal(GroupsConstants.Status.Active);
    chai.expect(res.body.createdTimestamp).to.exist;
    chai.expect(res.body.lastModifiedTimestamp).to.exist;

    // after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(2);

    // do a get
    testGroup.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroup.id}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.include({
      ...testGroup,
    });
    chai.expect(res.body._lang_en).to.exist;
    chai.expect(res.body._lang_ro).to.exist;
  }).timeout(10000);

  /**
   * delete with success
   */
  it('should delete with success', async () => {
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = testGroups[0];
    const testGroupID = testGroup.id;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.groups.length).to.equal(1);

    // call
    res = await supertest(TestConstants.WebServer)
      .delete(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testGroupID);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(0);

    // do a get
    testGroup.id = res.body.id;
    res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroup.id}`)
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
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = _.cloneDeep(testGroups[0]);
    const testGroupID = testGroup.id;

    testGroup.name = 'new name';
    delete testGroup.id;
    delete testGroup.type;
    delete testGroup.schedules;
    delete testGroup._lang_en;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.groups.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testGroup,
        students: [{ id: testGroup.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);
  }).timeout(10000);

  /**
   * put with success remove students and add students
   */
  it('should put with success remove students and add students', async () => {
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = _.cloneDeep(testGroups[0]);
    const testGroupID = testGroup.id;

    testGroup.name = 'new name';
    delete testGroup.id;
    delete testGroup.type;
    delete testGroup.schedules;
    delete testGroup._lang_en;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.groups.length).to.equal(1);

    // call to remove students
    let res = await supertest(TestConstants.WebServer)
      .put(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testGroup,
        students: [],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(0);

    // call again and add student
    res = await supertest(TestConstants.WebServer)
      .put(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        ...testGroup,
        students: [{ id: testGroup.students[0].id }],
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);

    // events after
    eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 2);

    // check students after
    studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);
  }).timeout(10000);

  /**
   * the students removed from a group (as the UI does it): the group stays in its schedules, the schedules keep the
   * group without them; the students leave the group
   */
  it('should keep the group in its schedules when its students are removed', async () => {
    // stub: group1 has the student user1 and is in schedule1 (the test data)
    const schedules = await SchedulesDatabase.collection(_ctx);
    const scheduleBefore = await schedules.findOne({ id: 'schedule1' });
    chai.expect(scheduleBefore.groups.map((group) => group.id)).to.deep.equal(['group1']);

    // call: remove user1 from group1
    const res = await supertest(TestConstants.WebServer)
      .patch(`${GroupsConstants.ApiPath}/group1`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({ add: { students: [] }, remove: { students: [{ id: 'user1' }] } });
    chai.expect(res.status).to.equal(200);

    // check: the group has no student, it is still in schedule1 (referenced there without the student) and in its
    // schedules
    const group = await (await GroupsDatabase.collection(_ctx)).findOne({ id: 'group1' });
    chai.expect(group.students).to.deep.equal([]);
    chai.expect(group.schedules.map((schedule) => schedule.id)).to.deep.equal(['schedule1']);
    const scheduleAfter = await schedules.findOne({ id: 'schedule1' });
    chai.expect(scheduleAfter.groups.map((item) => item.id)).to.deep.equal(['group1']);
    chai.expect(scheduleAfter.groups[0].students).to.deep.equal([]);

    // check: the student left the group
    const student = await (await StudentsDatabase.collection(_ctx)).findOne({ id: 'user1' });
    chai.expect(student.groups).to.deep.equal([]);
  }).timeout(10000);

  /**
   * patch with success
   */
  it('should patch with success', async () => {
    const testGroups = _.cloneDeep(TestConstants.Groups);
    const testGroup = testGroups[0];
    const testGroupID = testGroup.id;

    testGroup.name = 'new name';
    delete testGroup.id;
    delete testGroup.type;
    delete testGroup.schedules;
    delete testGroup._lang_en;

    // events before
    let eventsCountBefore = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count before: ${eventsCountBefore}\n`);

    // check students before
    let studentsBefore = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents before: ${JSON.stringify(studentsBefore, null, 2)}\n`);
    chai.expect(studentsBefore.groups.length).to.equal(1);

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer)
      .send({
        set: {
          ...testGroup,
          students: [{ id: testGroup.students[0].id }],
        },
      });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);

    // events after
    let eventsCountAfter = await (await EventsDatabase.collection(_ctx)).countDocuments();
    console.log(`\nEvents count after: ${eventsCountAfter}\n`);
    chai.expect(eventsCountAfter).to.equal(eventsCountBefore + 1);

    // check students after
    let studentsAfter = await (await StudentsDatabase.collection(_ctx)).findOne({ id: testGroup.students[0].id });
    console.log(`\nStudents after: ${JSON.stringify(studentsAfter, null, 2)}\n`);
    chai.expect(studentsAfter.groups.length).to.equal(1);

    // do a get
    res = await supertest(TestConstants.WebServer)
      .get(`${GroupsConstants.ApiPath}/${testGroupID}`)
      .set('x-tenant-id', _ctx.tenantID)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    chai.expect(res.body.id).to.equal(testGroupID);
    chai.expect(res.body.name).to.equal(testGroup.name);
  }).timeout(10000);
});
