const Joi = require('joi');
const sinon = require('sinon');
const chai = require('chai');

const UsersConstants = require('../../../services/users/users.constants.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const Config = require('../../../services/config.roles.permissions.json');
const StudentsService = require('../../../services/students/students.service.js');
const ProfessorsService = require('../../../services/professors/professors.service.js');
const GroupsService = require('../../../services/groups/groups.service.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const RolesPermissions = require('../../../services/roles.permissions.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');

/**
 * what a member sees of the school, by its roles in the school of the request (_ctx.roles, set only by the users-auth
 * middleware): the permissions (config.roles.permissions.json) and how they are applied
 */
describe('Roles Permissions', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  const services = ['students', 'professors', 'groups', 'schedules'];
  let stubSchedules = null; // the schedules of the current user
  let stubSettings = null; // the settings of the school

  beforeEach(async function () {
    const user = { id: 'user1' };
    const value = [
      {
        id: 's1',
        groups: [{ id: 'g1', students: [user, { id: 'user5' }] }],
        professors: [user],
        students: [{ id: 'user2' }],
      },
      { id: 's2', groups: [{ id: 'g1' }, { id: 'g2' }], professors: [{ id: 'user4' }, user], students: [user] },
      { id: 's3', professors: [user], students: [{ id: 'user2' }, user] },
    ];
    stubSchedules = sinon.stub(SchedulesRest, 'getAll').resolves({ status: 200, value });
    stubSettings = sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { classmates: 'show' } });
  });

  afterEach(async function () {
    sinon.restore();
    delete Config.roles.assistant;
    delete Config.roles.teacher;
  });

  /**
   * a person of a list, of a group or of a schedule, and without its email
   */
  const getPerson = (id) => ({ id, user: { name: `Name ${id}`, email: `${id}@testdomain.test` } });
  const getPersonNoEmail = (id) => ({ id, user: { name: `Name ${id}` } });

  /**
   * restrict a list of the roles: { status, value: scope, filter } with the filter of what they see
   */
  const restrict = async (roles, serviceName, query = {}) => {
    const filter = { filter: { $and: [{ name: 'a' }] }, ...query };
    const res = await RolesPermissions.restrict(filter, serviceName, { ..._ctx, roles });
    return { ...res, filter: filter.filter };
  };

  /**
   * hide from an answer what the roles do not see
   */
  const hide = async (roles, serviceName, objs) => {
    const { value: scope } = await restrict(roles, serviceName);
    return await RolesPermissions.hide(objs, scope, _ctx);
  };

  /**
   * every role is in the permissions, with all the lists and all the people inside their objects, what it hides of the
   * people is always written, and only words and fields that exist are used: a role that is added, or a word that is
   * written wrong, can not be forgotten
   */
  it('should have valid permissions for every role', async () => {
    chai.expect(Config.roles).to.have.all.keys(Object.values(UsersConstants.Roles));

    // the rule of a list: only the fields of the list
    const contains = Joi.valid('contains-current-user');
    const ofSchedules = {
      'schedules.professors': contains,
      'schedules.students': contains,
      'schedules.groups.students': contains,
    };
    const rules = {
      students: { id: Joi.valid('is-current-user'), ...ofSchedules },
      professors: { id: Joi.valid('is-current-user'), ...ofSchedules },
      groups: { students: contains, ...ofSchedules },
      schedules: { professors: contains, students: contains, 'groups.students': contains },
    };
    const getShow = (serviceName) =>
      Joi.alternatives(Joi.valid('all', 'none'), Joi.object(rules[serviceName]).min(1)).required();

    // the people of a list, or inside an object
    const hideFields = Joi.array().items(Joi.string().valid('user.email')).required();
    const peopleShow = Joi.valid('all', 'none', 'school-setting-classmates').required();
    const people = Joi.object({ show: peopleShow, hideFields }).required();

    const schema = Joi.alternatives(
      Joi.valid('all', 'none'),
      Joi.object({
        students: Joi.object({ show: getShow('students'), hideFields }).required(),
        professors: Joi.object({ show: getShow('professors'), hideFields }).required(),
        groups: Joi.object({ show: getShow('groups') }).required(),
        'groups.students': people,
        schedules: Joi.object({ show: getShow('schedules') }).required(),
        'schedules.professors': people,
        'schedules.students': people,
        'schedules.groups.students': people,
      })
    );
    for (const [role, permissions] of Object.entries(Config.roles)) {
      chai.expect(schema.validate(permissions).error, role).to.equal(undefined);
    }

    // the setting of the school
    chai.expect(RolesPermissions.SchoolSettings).to.deep.equal({
      'school-setting-classmates': { name: 'classmates', value: 'show' },
    });
  });

  /**
   * the people and the references of each service are the ones of its getConfig: all the places that have people are in
   * them (people that are forgotten would not be hidden), and every reference to the objects of a service exists
   */
  it('should have the references of the services', async () => {
    const expectedServices = {
      students: [StudentsService, StudentsRest],
      professors: [ProfessorsService, ProfessorsRest],
      groups: [GroupsService, GroupsRest],
      schedules: [SchedulesService, SchedulesRest],
    };
    chai.expect(Object.keys(RolesPermissions.Services)).to.have.members(services);

    // the references of each service: the config that it gives to the database utils
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });
    const references = {};
    for (const [name, [service]] of Object.entries(expectedServices)) {
      await service.getAll({ filter: {} }, _ctx);
      references[name] = stubGetAll.lastCall.args[0].references;
    }

    // the fields of a service that have the objects of another one: its references, and the references that they keep
    // (the schedules keep the students of their groups: the projection of their reference to the groups has them)
    const getFields = (serviceName, otherName) => {
      const fields = [];
      for (const { fieldName, service, projection } of references[serviceName]) {
        const place = fieldName.replaceAll('[]', '');
        const [target] = Object.entries(expectedServices).find(([, [, rest]]) => rest === service) || [];
        if (target === otherName) {
          fields.push(place);
        }
        const inside = target ? references[target].filter((r) => projection[r.fieldName.replace('[]', '')]) : [];
        for (const reference of inside) {
          if (reference.service === expectedServices[otherName][1]) {
            fields.push(`${place}.${reference.fieldName.replace('[]', '')}`);
          }
        }
      }
      return fields;
    };
    for (const [name, { people, referencedBy, rest }] of Object.entries(RolesPermissions.Services)) {
      // its people: the references to the students and to the professors
      const expectedPeople = {};
      for (const field of [...getFields(name, 'students'), ...getFields(name, 'professors')]) {
        expectedPeople[field] = { field: `${field}.id` };
      }
      chai.expect(people, name).to.deep.equal(expectedPeople);

      // where it is referenced: every place is a reference of the other service, and all the places of that service
      const otherNames = new Set(Object.values(referencedBy).map((reference) => reference.serviceName));
      const expectedReferences = {};
      for (const otherName of otherNames) {
        for (const field of getFields(otherName, name)) {
          expectedReferences[`${otherName}.${field}`] = { serviceName: otherName, field: `${field}.id` };
        }
        chai.expect(RolesPermissions.Services[otherName].rest).to.equal(expectedServices[otherName][1]);
      }
      chai.expect(referencedBy, name).to.deep.equal(expectedReferences);
      chai.expect(rest ?? expectedServices[name][1]).to.equal(expectedServices[name][1]);
    }
    chai
      .expect(Object.keys(RolesPermissions.Services.students.referencedBy))
      .to.have.members(['schedules.students', 'schedules.groups.students']);
    chai
      .expect(Object.keys(RolesPermissions.Services.schedules.people))
      .to.have.members(['professors', 'students', 'groups.students']);
  });

  /**
   * who sees what: written again here, so a change of the permissions is never a mistake
   */
  it('should have the permissions of each role', async () => {
    chai.expect(Config.roles).to.deep.equal({
      admin: 'all',
      'portal-admin': 'none',
      professor: {
        students: { show: { 'schedules.professors': 'contains-current-user' }, hideFields: [] },
        professors: { show: 'all', hideFields: [] },
        groups: { show: { 'schedules.professors': 'contains-current-user' } },
        'groups.students': { show: 'all', hideFields: [] },
        schedules: { show: { professors: 'contains-current-user' } },
        'schedules.professors': { show: 'all', hideFields: [] },
        'schedules.students': { show: 'all', hideFields: [] },
        'schedules.groups.students': { show: 'all', hideFields: [] },
      },
      student: {
        students: { show: { id: 'is-current-user' }, hideFields: ['user.email'] },
        professors: {
          show: {
            'schedules.students': 'contains-current-user',
            'schedules.groups.students': 'contains-current-user',
          },
          hideFields: [],
        },
        groups: { show: { students: 'contains-current-user' } },
        'groups.students': { show: 'school-setting-classmates', hideFields: ['user.email'] },
        schedules: { show: { students: 'contains-current-user', 'groups.students': 'contains-current-user' } },
        'schedules.professors': { show: 'all', hideFields: [] },
        'schedules.students': { show: 'school-setting-classmates', hideFields: ['user.email'] },
        'schedules.groups.students': { show: 'school-setting-classmates', hideFields: ['user.email'] },
      },
    });
  });

  /**
   * a school admin and a call without roles (another service, the same process) see everything, nothing is read
   */
  it('should not restrict an admin and a call of a service', async () => {
    for (const roles of [['admin'], ['student', 'admin'], undefined]) {
      for (const serviceName of services) {
        const res = await restrict(roles, serviceName, { sort: { 'students.user.email': 1 } });
        chai.expect(res).to.deep.equal({ status: 200, value: null, filter: { $and: [{ name: 'a' }] } });
      }
      const group = { id: 'g9', students: [getPerson('user1'), getPerson('user2')] };
      const res = await hide(roles, 'groups', [group]);
      chai.expect(res.value).to.deep.equal([{ id: 'g9', students: [getPerson('user1'), getPerson('user2')] }]);
    }
    chai.expect(stubSchedules.callCount + stubSettings.callCount).to.equal(0);
  });

  /**
   * a portal admin, a role that is not in the permissions (or that does not see the list, or has a word that does not
   * exist) and a member without roles see nothing inside a school
   */
  it('should show nothing without a permission', async () => {
    for (const show of [undefined, 'none', 'some', '']) {
      Config.roles.assistant = Object.fromEntries(services.map((name) => [name, { show, hideFields: [] }]));
      for (const roles of [['portal-admin'], ['other'], ['constructor'], ['assistant'], []]) {
        for (const serviceName of services) {
          const res = await restrict(roles, serviceName, { sort: { name: 1 } });
          chai.expect(res.filter).to.deep.equal({ $and: [{ $and: [{ name: 'a' }] }, { id: { $in: [] } }] });
        }
      }
    }
    chai.expect(stubSchedules.callCount).to.equal(0);

    // also the people of what would be read
    const res = await hide(['portal-admin'], 'groups', [{ id: 'g1', students: [getPerson('user2')] }]);
    chai.expect(res.value).to.deep.equal([{ id: 'g1', students: [] }]);
  });

  /**
   * a student: itself, the professors of the schedules where it is (or one of its groups), its groups, its schedules; a
   * filter on the list itself, only the professors need a read (one, for all of them)
   */
  it('should restrict the lists of a student', async () => {
    for (const [serviceName, seen, reads] of [
      ['students', [{ id: { $in: ['user1'] } }], 0],
      ['professors', [{ id: { $in: ['user4', 'user1'] } }, { id: { $in: ['user1'] } }], 1], // of s2 and s3, of s1
      ['groups', [{ 'students.id': { $in: ['user1'] } }], 0],
      ['schedules', [{ 'students.id': { $in: ['user1'] } }, { 'groups.students.id': { $in: ['user1'] } }], 0],
    ]) {
      stubSchedules.resetHistory();
      const res = await restrict(['student'], serviceName);
      chai.expect(res.filter).to.deep.equal({ $and: [{ $and: [{ name: 'a' }] }, { $or: seen }] });
      chai.expect(stubSchedules.callCount, serviceName).to.equal(reads);
    }

    // the schedules where it is: in one read
    await restrict(['student'], 'professors');
    const search =
      'students.id,groups.students.id=string(user1)&projection=students.id,professors.id,groups.students.id';
    chai.expect(stubSchedules.lastCall.args[0]).to.equal(search);

    // none
    stubSchedules.resolves({ status: 200, value: [] });
    const none = { id: { $in: [] } };
    chai.expect((await restrict(['student'], 'professors')).filter.$and[1]).to.deep.equal({ $or: [none, none] });

    // they can not be read
    stubSchedules.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await restrict(['student'], 'professors')).status).to.equal(500);
  });

  /**
   * a professor: the students of the schedules it teaches (also of their groups), all the professors, the groups of
   * these schedules, the schedules; one read of its schedules at most, and everything is found by its id
   */
  it('should restrict the lists of a professor', async () => {
    for (const [serviceName, seen, reads] of [
      ['students', [{ id: { $in: ['user2', 'user1', 'user5'] } }], 1], // also the ones of the groups of the schedules
      ['groups', [{ id: { $in: ['g1', 'g2'] } }], 1],
      ['schedules', [{ 'professors.id': { $in: ['user1'] } }], 0],
    ]) {
      stubSchedules.resetHistory();
      const res = await restrict(['professor'], serviceName);
      chai.expect(res.filter).to.deep.equal({ $and: [{ $and: [{ name: 'a' }] }, { $or: seen }] });
      chai.expect(stubSchedules.callCount, serviceName).to.equal(reads);
    }

    // the schedules that it teaches
    await restrict(['professor'], 'groups');
    const search = 'professors.id=string(user1)&projection=professors.id,groups.id';
    chai.expect(stubSchedules.lastCall.args[0]).to.equal(search);
    await restrict(['professor'], 'students');
    const searchStudents = 'professors.id=string(user1)&projection=professors.id,students.id,groups.students.id';
    chai.expect(stubSchedules.lastCall.args[0]).to.equal(searchStudents);

    // all the professors: no filter, no read
    stubSchedules.resetHistory();
    const res = await restrict(['professor'], 'professors');
    chai.expect(res.filter).to.deep.equal({ $and: [{ name: 'a' }] });
    chai.expect(stubSchedules.callCount).to.equal(0);
  });

  /**
   * a member with both roles sees what each of them sees; one read for both of them, none when one of them sees the list
   */
  it('should restrict the lists of a professor that is also a student', async () => {
    for (const [serviceName, seen, reads] of [
      ['groups', [{ 'students.id': { $in: ['user1'] } }, { id: { $in: ['g1', 'g2'] } }], 1],
      [
        'schedules',
        [
          { 'students.id': { $in: ['user1'] } },
          { 'groups.students.id': { $in: ['user1'] } },
          { 'professors.id': { $in: ['user1'] } },
        ],
        0,
      ],
    ]) {
      stubSchedules.resetHistory();
      const res = await restrict(['student', 'professor'], serviceName);
      chai.expect(res.filter.$and[1]).to.deep.equal({ $or: seen });
      chai.expect(stubSchedules.callCount, serviceName).to.equal(reads);
    }

    // all the professors
    stubSchedules.resetHistory();
    const res = await restrict(['student', 'professor'], 'professors');
    chai.expect(res.filter).to.deep.equal({ $and: [{ name: 'a' }] });
    chai.expect(stubSchedules.callCount).to.equal(0);
  });

  /**
   * the rules of several roles that need the schedules: one read, and each rule takes only the schedules where its field
   * has the current user
   */
  it('should read the schedules once for all the roles', async () => {
    const rule = { 'schedules.groups.students': 'contains-current-user' };
    Config.roles.assistant = { professors: { show: rule, hideFields: [] } };
    const res = await restrict(['assistant', 'student'], 'professors');
    chai.expect(res.filter.$and[1]).to.deep.equal({
      $or: [
        { id: { $in: ['user1'] } }, // the assistant: of s1, it is in the students of its groups
        { id: { $in: ['user4', 'user1'] } }, // the student: of s2 and s3, it is in their students
        { id: { $in: ['user1'] } }, // the student: the same as the assistant
      ],
    });
    chai.expect(stubSchedules.callCount).to.equal(1);
    const search =
      'groups.students.id,students.id=string(user1)&projection=groups.students.id,professors.id,students.id';
    chai.expect(stubSchedules.firstCall.args[0]).to.equal(search);
  });

  /**
   * a field or a word of a rule that does not exist shows nothing (the other fields of the rule show what they show)
   */
  it('should show nothing by a field or a word that does not exist', async () => {
    for (const rule of [
      { other: 'contains-current-user' },
      { 'students.id': 'contains-current-user' },
      { professors: 'contains-current-user' }, // not a field of the groups
      { 'schedules.other': 'contains-current-user' },
      { schedules: 'contains-current-user' },
      { 'students.students': 'contains-current-user' }, // the students do not have the groups
      { students: 'not-contains-current-user' },
      { students: 'all' },
      {},
    ]) {
      Config.roles.assistant = { groups: { show: rule }, 'groups.students': { show: 'all', hideFields: [] } };
      const res = await restrict(['assistant'], 'groups');
      chai.expect(res.filter.$and[1], JSON.stringify(rule)).to.deep.equal({ id: { $in: [] } });

      Config.roles.assistant.groups.show = { ...rule, 'schedules.professors': 'contains-current-user' };
      const resOther = await restrict(['assistant'], 'groups');
      chai.expect(resOther.filter.$and[1]).to.deep.equal({ $or: [{ id: { $in: ['g1', 'g2'] } }] });
    }
  });

  /**
   * a rule by the people of a service that does not reference the objects of the list shows nothing, nothing is read (the
   * groups have students, but the students are found only by the schedules)
   */
  it('should show nothing by a service that does not reference the objects', async () => {
    Config.roles.assistant = { students: { show: { 'groups.students': 'contains-current-user' }, hideFields: [] } };
    const res = await restrict(['assistant'], 'students');
    chai.expect(res.filter.$and[1]).to.deep.equal({ id: { $in: [] } });
    chai.expect(stubSchedules.callCount).to.equal(0);
  });

  /**
   * a student sees the other students without their emails (its own one it sees), in its groups, its schedules and the
   * groups of its schedules; the professors of its schedules with their emails
   */
  it('should hide the emails of the other students from a student', async () => {
    const getStudents = () => [getPerson('user1'), getPerson('user2')];
    const group = { id: 'g1', students: getStudents() };
    const schedule = {
      id: 's1',
      students: getStudents(),
      groups: [{ id: 'g2', students: getStudents() }, { id: 'g5' }],
      professors: [getPerson('user3')],
    };

    // call
    await hide(['student'], 'groups', [group]);
    await hide(['student'], 'schedules', [schedule]);

    // check
    const students = [getPerson('user1'), getPersonNoEmail('user2')];
    chai.expect(group).to.deep.equal({ id: 'g1', students });
    chai.expect(schedule).to.deep.equal({
      id: 's1',
      students,
      groups: [{ id: 'g2', students }, { id: 'g5' }],
      professors: [getPerson('user3')],
    });

    // case: a projection without the id of the students (not known to be the current user), without their users
    const partial = { students: [{ user: { email: 'user1@testdomain.test' } }, { id: 'user2' }] };
    await hide(['student'], 'groups', [partial]);
    chai.expect(partial).to.deep.equal({ students: [{ user: {} }, { id: 'user2' }] });
  });

  /**
   * the other students by the setting of the school: shown, or hidden (the student sees only itself); it is read once,
   * and only when there are students in the answer
   */
  it('should show the other students by the setting of the school', async () => {
    const getGroups = () => [
      { id: 'g1', students: [{ id: 'user1' }, { id: 'user2' }] },
      { id: 'g2', students: [{ id: 'user2' }, { id: 'user1' }] },
    ];

    // show
    const res = await hide(['student'], 'groups', getGroups());
    chai.expect(res.value).to.deep.equal(getGroups());
    chai.expect(stubSettings.callCount).to.equal(1);
    chai.expect(stubSettings.firstCall.args[0]).to.equal('school1');

    // hide, or a value that is not known: only itself, also in the groups of a schedule; the professors are seen
    for (const classmates of ['hide', undefined]) {
      stubSettings.resolves({ status: 200, value: { classmates } });
      const resHide = await hide(['student'], 'groups', getGroups());
      chai.expect(resHide.value).to.deep.equal([
        { id: 'g1', students: [{ id: 'user1' }] },
        { id: 'g2', students: [{ id: 'user1' }] },
      ]);
      const resSchedule = await hide(['student'], 'schedules', [
        { id: 's1', students: [{ id: 'user2' }], groups: getGroups(), professors: [{ id: 'user3' }] },
      ]);
      chai.expect(resSchedule.value).to.deep.equal([
        {
          id: 's1',
          students: [],
          groups: [
            { id: 'g1', students: [{ id: 'user1' }] },
            { id: 'g2', students: [{ id: 'user1' }] },
          ],
          professors: [{ id: 'user3' }],
        },
      ]);
    }

    // the students only in the groups of a schedule: the setting is read; without students, a professor: it is not
    stubSettings.resetHistory();
    await hide(['student'], 'schedules', [{ id: 's1', groups: getGroups() }]);
    chai.expect(stubSettings.callCount).to.equal(1);
    await hide(['student'], 'groups', [{ id: 'g1' }]);
    await hide(['student'], 'schedules', [{ id: 's1', professors: [{ id: 'user3' }] }]);
    await hide(['professor'], 'groups', getGroups());
    chai.expect(stubSettings.callCount).to.equal(1);

    // it can not be read
    stubSettings.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await hide(['student'], 'groups', getGroups())).status).to.equal(500);
  });

  /**
   * a professor sees all the students of what it teaches, and the professors, with their emails
   */
  it('should show the emails to a professor', async () => {
    stubSettings.resolves({ status: 200, value: { classmates: 'hide' } });
    const getSchedule = () => ({
      id: 's1',
      students: [getPerson('user2')],
      groups: [{ id: 'g1', students: [getPerson('user2'), getPerson('user3')] }],
      professors: [getPerson('user1'), getPerson('user4')],
    });

    // call
    const res = await hide(['professor'], 'schedules', [getSchedule()]);
    chai.expect(res.value).to.deep.equal([getSchedule()]);
    const resGroups = await hide(['professor'], 'groups', getSchedule().groups);
    chai.expect(resGroups.value).to.deep.equal(getSchedule().groups);
    for (const serviceName of ['students', 'professors']) {
      const resPeople = await hide(['professor'], serviceName, [getPerson('user2')]);
      chai.expect(resPeople.value).to.deep.equal([getPerson('user2')]);
    }

    // a student sees the emails of its professors
    const resStudent = await hide(['student'], 'professors', [getPerson('user4')]);
    chai.expect(resStudent.value).to.deep.equal([getPerson('user4')]);
  });

  /**
   * a professor that is also a student: all the students with their emails where it teaches, without the emails (and by
   * the setting) where it is a student; the role that shows an object is known from the object, nothing more is read
   */
  it('should show the students of a professor that is also a student', async () => {
    const roles = ['student', 'professor'];
    const getGroup = (id) => ({ id, students: [getPerson('user1'), getPerson('user2')] });
    const getSchedule = (id, professorID) => ({ ...getGroup(id), professors: [getPerson(professorID)] });
    const students = [getPerson('user1'), getPersonNoEmail('user2')];

    // the group g1 is of a schedule that it teaches, the group g9 is not
    const res = await hide(roles, 'groups', [getGroup('g1'), getGroup('g9')]);
    chai.expect(res.value).to.deep.equal([getGroup('g1'), { id: 'g9', students }]);
    chai.expect(stubSchedules.callCount).to.equal(1);

    // the schedule s1 has it in its professors, the schedule s9 has not
    const resSchedules = await hide(roles, 'schedules', [getSchedule('s1', 'user1'), getSchedule('s9', 'user4')]);
    const notTaught = { ...getSchedule('s9', 'user4'), students };
    chai.expect(resSchedules.value).to.deep.equal([getSchedule('s1', 'user1'), notTaught]);
    chai.expect(stubSchedules.callCount).to.equal(1);

    // the other students are hidden by the setting: only where it does not teach
    stubSettings.resolves({ status: 200, value: { classmates: 'hide' } });
    const resHide = await hide(roles, 'groups', [getGroup('g1'), getGroup('g9')]);
    chai.expect(resHide.value).to.deep.equal([getGroup('g1'), { id: 'g9', students: [getPerson('user1')] }]);

    // a projection without the fields of the rules: which role shows it is not known, only what all of them see
    const getPartial = () => ({ id: 's1', students: [getPerson('user2')], professors: [{ user: { name: 'a' } }] });
    const resPartial = await hide(roles, 'schedules', [getPartial()]);
    chai.expect(resPartial.value).to.deep.equal([{ ...getPartial(), students: [] }]);
    stubSettings.resolves({ status: 200, value: { classmates: 'show' } });
    const resShow = await hide(roles, 'schedules', [getPartial()]);
    chai.expect(resShow.value).to.deep.equal([{ ...getPartial(), students: [getPersonNoEmail('user2')] }]);
  });

  /**
   * a new role needs only its permissions: all the students and the groups without the emails, all the professors with them
   */
  it('should apply the permissions of a new role', async () => {
    const people = { show: 'all', hideFields: [] };
    const students = { show: 'all', hideFields: ['user.email'] };
    Config.roles.assistant = {
      students,
      professors: people,
      groups: { show: 'all' },
      'groups.students': students,
      schedules: { show: 'all' },
      'schedules.professors': people,
      'schedules.students': students,
      'schedules.groups.students': students,
    };
    const getGroup = () => ({ id: 'g9', students: [getPerson('user2')] });

    // everything (no filter), without the emails of the students
    for (const serviceName of services) {
      const res = await restrict(['assistant'], serviceName);
      chai.expect(res.filter).to.deep.equal({ $and: [{ name: 'a' }] });
    }
    const res = await hide(['assistant'], 'students', [getPerson('user1'), getPerson('user2')]);
    chai.expect(res.value).to.deep.equal([getPerson('user1'), getPersonNoEmail('user2')]);
    const schedule = {
      id: 's9',
      students: [getPerson('user2')],
      groups: [getGroup()],
      professors: [getPerson('user4')],
    };
    const resSchedules = await hide(['assistant'], 'schedules', [schedule]);
    chai.expect(resSchedules.value[0].students).to.deep.equal([getPersonNoEmail('user2')]);
    chai.expect(resSchedules.value[0].groups[0].students).to.deep.equal([getPersonNoEmail('user2')]);
    chai.expect(resSchedules.value[0].professors).to.deep.equal([getPerson('user4')]);

    // with another role: the students of what the professor teaches with their emails, of the others without
    const groups = [{ ...getGroup(), id: 'g1' }, getGroup()];
    const resBoth = await hide(['assistant', 'professor'], 'groups', groups);
    chai.expect(resBoth.value[0].students).to.deep.equal([getPerson('user2')]);
    chai.expect(resBoth.value[1].students).to.deep.equal([getPersonNoEmail('user2')]);

    // a list of people that both see: without the fields that one of them hides, a search by them is refused
    Config.roles.assistant.students = {
      show: { 'schedules.professors': 'contains-current-user' },
      hideFields: ['user.email'],
    };
    for (const roles of [
      ['assistant', 'professor'],
      ['professor', 'assistant'],
    ]) {
      const resPeople = await hide(roles, 'students', [getPerson('user2')]);
      chai.expect(resPeople.value).to.deep.equal([getPersonNoEmail('user2')]);
      const resSort = await restrict(roles, 'students', { sort: { 'user.email': 1 } });
      chai.expect(resSort.status).to.equal(400);
    }

    // the people inside the objects: all, none (only itself), not written (only itself)
    for (const [permission, expected] of [
      [{ show: 'all', hideFields: [] }, [{ id: 'user1' }, getPerson('user2')]],
      [{ show: 'all', hideFields: ['user.email'] }, [{ id: 'user1' }, getPersonNoEmail('user2')]],
      [{ show: 'none', hideFields: [] }, [{ id: 'user1' }]],
      [{ show: 'school-setting-other', hideFields: [] }, [{ id: 'user1' }]],
      [undefined, [{ id: 'user1' }]],
    ]) {
      Config.roles.assistant = { groups: { show: 'all' }, 'groups.students': permission };
      const group = { id: 'g9', students: [{ id: 'user1' }, getPerson('user2')] };
      const resGroup = await hide(['assistant'], 'groups', [group]);
      chai.expect(resGroup.value).to.deep.equal([{ id: 'g9', students: expected }]);
    }

    // an object that only one of the roles shows: what the other role hides is not hidden in it
    Config.roles.assistant = { groups: { show: 'all' }, 'groups.students': people };
    const notStudent = { id: 'g9', students: [getPerson('user2')] };
    const resOne = await hide(['assistant', 'student'], 'groups', [notStudent]);
    chai.expect(resOne.value).to.deep.equal([{ id: 'g9', students: [getPerson('user2')] }]);

    // a hidden field inside others, also when the person does not have them
    Config.roles.assistant = { students: { show: 'all', hideFields: ['user.address.city'] } };
    const resInside = await hide(['assistant'], 'students', [
      { id: 'user2' },
      { id: 'user3', user: { address: { city: 'a', street: 'b' } } },
    ]);
    chai.expect(resInside.value).to.deep.equal([{ id: 'user2' }, { id: 'user3', user: { address: { street: 'b' } } }]);

    // the role that shows no people does not change what the other role, that shows the same object, hides of them
    Config.roles.assistant = { groups: { show: 'all' }, 'groups.students': { show: 'none', hideFields: [] } };
    const group = { id: 'g9', students: [{ id: 'user1' }, getPerson('user2')] };
    const resNone = await hide(['assistant', 'student'], 'groups', [group]);
    chai.expect(resNone.value[0].students).to.deep.equal([{ id: 'user1' }, getPersonNoEmail('user2')]);
  });

  /**
   * a search and a sort by what the current user does not see are refused (it would tell it: who is in a group, an email)
   */
  it('should refuse a search and a sort by what is not seen', async () => {
    const search = async (roles, serviceName, field) => {
      const filter = { filter: { $and: [field] } };
      const res = await RolesPermissions.restrict(filter, serviceName, { ..._ctx, roles });
      return res.status;
    };
    const sort = async (roles, serviceName, field) =>
      (await restrict(roles, serviceName, { sort: { [field]: 1 } })).status;

    // the other students: also in an or, by a position, in a translation, by a part of them, by what has them
    for (const roles of [['student'], ['student', 'professor'], ['professor', 'student']]) {
      chai.expect(await search(roles, 'groups', { 'students.user.name': /a/i })).to.equal(400);
      chai.expect(await search(roles, 'groups', { $or: [{ name: 'a' }, { 'students.id': 'user2' }] })).to.equal(400);
      chai.expect(await search(roles, 'schedules', { 'groups.students.id': 'user2' })).to.equal(400);
      for (const field of [
        'students',
        'students.0.user.email',
        '_lang_en.students.id',
        'groups.students.id',
        'groups.0.students.1.id',
        'groups',
      ]) {
        chai.expect(await sort(roles, 'schedules', field), field).to.equal(400);
      }
    }
    const res = await restrict(['student'], 'groups', { sort: { 'students.id': 1 } });
    chai.expect(res.error.message).to.equal('The list can not be searched or sorted by "students.id"');
    chai.expect(stubSchedules.callCount + stubSettings.callCount).to.equal(0);

    // what it sees, and a field with a similar name
    chai.expect(await search(['student'], 'schedules', { 'professors.user.name': /a/i })).to.equal(200);
    chai.expect(await search(['student'], 'schedules', { 'groups.name': /a/i })).to.equal(200);
    chai.expect(await search(['student'], 'students', { 'user.email': /a/i })).to.equal(200);
    chai.expect(await sort(['student'], 'professors', 'user.email')).to.equal(200);
    chai.expect(await sort(['student'], 'groups', 'studentsCount')).to.equal(200);
    chai.expect(await sort(['student'], 'groups', 'student')).to.equal(200);
    chai.expect(await sort(['professor'], 'groups', 'students.user.email')).to.equal(200);
    chai.expect(await sort(['student', 'professor'], 'students', 'user.email')).to.equal(200);
    chai.expect((await RolesPermissions.restrict({}, 'groups', { ..._ctx, roles: ['student'] })).status).to.equal(200);

    // all the people are shown: their names can be searched, not their emails (and what has them)
    const people = { show: 'all', hideFields: ['user.email'] };
    Config.roles.assistant = { groups: { show: 'all' }, 'groups.students': people, students: people };
    chai.expect(await search(['assistant'], 'groups', { 'students.user.name': /a/i })).to.equal(200);
    chai.expect(await sort(['assistant'], 'groups', 'students.user.emailed')).to.equal(200);
    for (const field of ['students.user.email', 'students.0.user.email', 'students.user.email.x', 'students.user']) {
      chai.expect(await sort(['assistant'], 'groups', field), field).to.equal(400);
    }
    chai.expect(await search(['assistant'], 'students', { 'user.name': /a/i })).to.equal(200);
    chai.expect(await search(['assistant'], 'students', { 'user.email': /a/i })).to.equal(400);
    chai.expect(await sort(['assistant'], 'students', 'user.email')).to.equal(400);

    // a role that sees nothing of the list refuses nothing to the other role
    Config.roles.assistant = { groups: { show: 'none' }, 'groups.students': { show: 'none', hideFields: [] } };
    chai.expect(await search(['assistant', 'professor'], 'groups', { 'students.user.name': /a/i })).to.equal(200);

    // the people are not written, or not all of them are shown: no search by them
    for (const permission of [undefined, { show: 'none', hideFields: [] }]) {
      Config.roles.assistant = { groups: { show: 'all' }, 'groups.students': permission };
      chai.expect(await search(['assistant'], 'groups', { 'students.user.name': /a/i })).to.equal(400);
    }
  });

  /**
   * the fields that a client does not show, by the roles in each school and by the place of the people: a student does not
   * see the emails of the other students; only what all the roles hide
   */
  it('should tell a client the fields that are hidden', async () => {
    const email = {
      students: ['user.email'],
      'groups.students': ['user.email'],
      'schedules.students': ['user.email'],
      'schedules.groups.students': ['user.email'],
    };
    Config.roles.assistant = { students: { show: 'all', hideFields: ['user.name', 'user.email'] } };
    Config.roles.teacher = { 'groups.students': { show: 'none', hideFields: [] } }; // shows none of them
    Config.roles.assistant.groups = { show: 'all', hideFields: ['description'] }; // the student hides nothing of the groups
    for (const [roles, hideFields] of [
      [['student'], email],
      [['student', 'portal-admin', 'other'], email],
      [['student', 'assistant'], email],
      [['assistant', 'student'], email],
      [['assistant'], { students: ['user.name', 'user.email'], groups: ['description'] }],
      [['student', 'teacher'], email],
      [['teacher', 'student'], email],
      [['professor'], {}],
      [['student', 'professor'], {}],
      [['admin'], {}],
      [['student', 'admin'], {}],
      [['portal-admin'], {}],
      [undefined, {}],
    ]) {
      const res = RolesPermissions.addHideFields([{ id: 'school1', roles }]);
      chai.expect(res, JSON.stringify(roles)).to.deep.equal([{ id: 'school1', roles, hideFields }]);
    }
    chai.expect(RolesPermissions.addHideFields(undefined)).to.deep.equal([]);
  });
});
