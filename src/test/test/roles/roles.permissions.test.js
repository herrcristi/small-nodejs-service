const sinon = require('sinon');
const chai = require('chai');

const UsersConstants = require('../../../services/users/users.constants.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const GroupsService = require('../../../services/groups/groups.service.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const RolesPermissions = require('../../../services/roles.permissions.js');

/**
 * what a member sees of the school, by its roles in the school of the request (_ctx.roles, set only by the users-auth
 * middleware): the functions of each list (roles.permissions.js) and how the services call them
 */
describe('Roles Permissions', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  const services = ['students', 'professors', 'groups', 'schedules'];
  const nothing = { id: { $in: [] } };
  let stubSchedules = null; // the schedules of the current user
  let stubStudents = null; // the record of the current user as a student
  let stubSettings = null; // the settings of the school

  // the reads of the schedules of the current user (user1), by their exact search (decoded; another search finds none)
  const professorSearch = 'professors.id=string(user1)&projection=id,groups.id';
  const professorGroupsSearch = 'professors.id=string(user1)&projection=groups.id';
  const studentSearch = 'filter={"$or":[{"id":{"$in":["s4"]}},{"groups.id":{"$in":["g3"]}}]}&projection=professors.id';
  const getSchedules = () => ({
    // where it is a professor: s1 and s2 have groups, s3 does not
    [professorSearch]: [
      { id: 's1', groups: [{ id: 'g1' }, { id: 'g2' }] },
      { id: 's2', groups: [{ id: 'g1' }] },
      { id: 's3' },
    ],
    [professorGroupsSearch]: [{ groups: [{ id: 'g1' }, { id: 'g2' }] }, { groups: [{ id: 'g1' }] }, {}],
    // where it is a student (added to s4, its group g3): the professors user3 (in two of them) and user4
    [studentSearch]: [{ professors: [{ id: 'user3' }] }, { professors: [{ id: 'user3' }, { id: 'user4' }] }],
  });

  beforeEach(async function () {
    const schedules = getSchedules();
    stubSchedules = sinon
      .stub(SchedulesRest, 'getAll')
      .callsFake(async (search) => ({ status: 200, value: schedules[decodeURIComponent(search)] ?? [] }));
    const student = { id: 'user1', schedules: [{ id: 's4' }], groups: [{ id: 'g3' }] };
    stubStudents = sinon.stub(StudentsRest, 'getOne').resolves({ status: 200, value: student });
    stubSettings = sinon.stub(SchoolsRest, 'getSettings').resolves({ status: 200, value: { classmates: 'show' } });
  });

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * a person of a list, of a group or of a schedule, and without its email
   */
  const getPerson = (id) => ({ id, user: { name: `Name ${id}`, email: `${id}@testdomain.test` } });
  const getPersonNoEmail = (id) => ({ id, user: { name: `Name ${id}` } });

  /**
   * restrict a list for the roles: { status, value, filter } with the filter of what they see
   */
  const restrict = async (roles, serviceName, query = {}) => {
    const filter = { filter: { $and: [{ name: 'a' }] }, ...query };
    const res = await RolesPermissions.restrict(filter, serviceName, { ..._ctx, roles });
    return { ...res, filter: filter.filter };
  };

  /**
   * the filter of the request with the one of the list
   */
  const getSeen = (listFilter) => ({ $and: [{ $and: [{ name: 'a' }] }, listFilter] });

  /**
   * remove from an answer what the roles do not see
   */
  const filterValues = async (roles, serviceName, objs) => {
    return await RolesPermissions.filterAllowedValues(objs, serviceName, { ..._ctx, roles });
  };

  /**
   * the roles are the ones written in roles.permissions.js: a new role sees nothing of a school until it is written there
   */
  it('should know every role', async () => {
    chai.expect(Object.values(UsersConstants.Roles)).to.have.members(['portal-admin', 'admin', 'professor', 'student']);
    for (const serviceName of services) {
      const res = await restrict(['new-role'], serviceName);
      chai.expect(res.filter, serviceName).to.deep.equal(getSeen(nothing));
    }
  });

  /**
   * a school admin and a call without roles (another service, the same process) see everything, nothing is read
   */
  it('should not restrict an admin and a call of a service', async () => {
    for (const roles of [['admin'], ['student', 'admin'], undefined]) {
      for (const serviceName of services) {
        const res = await restrict(roles, serviceName, { sort: { 'students.user.email': 1 } });
        chai.expect(res).to.deep.equal({ status: 200, value: false, filter: { $and: [{ name: 'a' }] } });
      }
      const group = { id: 'g9', students: [getPerson('user2')] };
      const resGroups = await filterValues(roles, 'groups', [group]);
      chai.expect(resGroups.value).to.deep.equal([{ id: 'g9', students: [getPerson('user2')] }]);
      const resProfessors = await filterValues(roles, 'professors', [getPerson('user3')]);
      chai.expect(resProfessors.value).to.deep.equal([getPerson('user3')]);
    }
    chai.expect(stubSchedules.callCount + stubSettings.callCount).to.equal(0);
  });

  /**
   * a portal admin, a role that is not known and a member without roles see nothing inside a school (and in what would
   * be read, what a student sees)
   */
  it('should show nothing to another role', async () => {
    for (const roles of [['portal-admin'], ['other'], []]) {
      for (const serviceName of services) {
        const res = await restrict(roles, serviceName, { sort: { name: 1 } });
        chai.expect(res.value).to.equal(true);
        chai.expect(res.filter, serviceName).to.deep.equal(getSeen(nothing));
      }

      // what would be read: what a student sees in it (no email of another person)
      const group = { id: 'g9', students: [getPerson('user2')] };
      await filterValues(roles, 'groups', [group]);
      chai.expect(group).to.deep.equal({ id: 'g9', students: [getPersonNoEmail('user2')] });
    }
    chai.expect(stubSchedules.callCount).to.equal(0);
  });

  /**
   * a student: itself, the professors of its schedules (its own record, then one read of the schedules: the ones where it
   * is added, or one of its groups is), the groups where it is a student, the schedules where it is a student or one of
   * its groups is
   */
  it('should restrict the lists of a student', async () => {
    for (const [serviceName, listFilter, reads] of [
      ['students', { $or: [{ id: 'user1' }] }, 0],
      ['professors', { id: { $in: ['user3', 'user4'] } }, 1],
      ['groups', { $or: [{ 'students.id': 'user1' }] }, 0],
      ['schedules', { $or: [{ 'students.id': 'user1' }, { 'groups.students.id': 'user1' }] }, 0],
    ]) {
      stubSchedules.resetHistory();
      stubStudents.resetHistory();
      const res = await restrict(['student'], serviceName);
      chai.expect(res.filter, serviceName).to.deep.equal(getSeen(listFilter));
      chai.expect(stubSchedules.callCount, serviceName).to.equal(reads);
      chai.expect(stubStudents.callCount, serviceName).to.equal(reads);
    }

    // its own record (the schedules where it is added, its groups), then the schedules: only the ids of their professors
    await restrict(['student'], 'professors');
    chai.expect(stubStudents.lastCall.args.slice(0, 2)).to.deep.equal(['user1', { 'schedules.id': 1, 'groups.id': 1 }]);
    chai.expect(decodeURIComponent(stubSchedules.lastCall.args[0])).to.equal(studentSearch);

    // only added to schedules, or only in groups
    const getSearch = (schedulesIDs, groupsIDs) => {
      const filter = { $or: [{ id: { $in: schedulesIDs } }, { 'groups.id': { $in: groupsIDs } }] };
      return `filter=${JSON.stringify(filter)}&projection=professors.id`;
    };
    stubStudents.resolves({ status: 200, value: { id: 'user1', schedules: [{ id: 's4' }, { id: 's5' }] } });
    await restrict(['student'], 'professors');
    chai.expect(decodeURIComponent(stubSchedules.lastCall.args[0])).to.equal(getSearch(['s4', 's5'], []));
    stubStudents.resolves({ status: 200, value: { id: 'user1', groups: [{ id: 'g3' }], schedules: [] } });
    await restrict(['student'], 'professors');
    chai.expect(decodeURIComponent(stubSchedules.lastCall.args[0])).to.equal(getSearch([], ['g3']));

    // none: no schedule and no group, or no record (the schedules are not read)
    stubSchedules.resetHistory();
    for (const answer of [
      { status: 200, value: { id: 'user1', groups: [], schedules: [] } },
      { status: 200, value: { id: 'user1' } },
      { status: 404, error: { message: 'Not found user1' } },
    ]) {
      stubStudents.resolves(answer);
      const resNone = await restrict(['student'], 'professors');
      chai.expect(resNone.filter).to.deep.equal(getSeen(nothing));
    }
    chai.expect(stubSchedules.callCount).to.equal(0);

    // its record or its schedules can not be read
    stubStudents.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await restrict(['student'], 'professors')).status).to.equal(500);
    stubStudents.resolves({ status: 200, value: { id: 'user1', groups: [{ id: 'g3' }] } });
    stubSchedules.resolves({ status: 503, error: { message: 'Database failure' } });
    chai.expect((await restrict(['student'], 'professors')).status).to.equal(503);
  });

  /**
   * a professor: the students of its schedules (they have one of these schedules, or one of their groups; one read of the
   * schedules), all the professors, the groups of its schedules (one read), the schedules where it is a professor
   */
  it('should restrict the lists of a professor', async () => {
    const ofSchedules = [{ 'schedules.id': { $in: ['s1', 's2', 's3'] } }, { 'groups.id': { $in: ['g1', 'g2'] } }];
    for (const [serviceName, listFilter, search] of [
      ['students', { $or: ofSchedules }, professorSearch],
      ['groups', { $or: [{ id: { $in: ['g1', 'g2'] } }] }, professorGroupsSearch],
      ['schedules', { $or: [{ 'professors.id': 'user1' }] }, null],
    ]) {
      stubSchedules.resetHistory();
      const res = await restrict(['professor'], serviceName);
      chai.expect(res.filter, serviceName).to.deep.equal(getSeen(listFilter));
      chai.expect(stubSchedules.callCount, serviceName).to.equal(search ? 1 : 0);
      chai.expect(stubSchedules.lastCall?.args[0] ?? null, serviceName).to.equal(search);
    }
    chai.expect(stubStudents.callCount).to.equal(0);

    // all the professors: no filter, no read
    stubSchedules.resetHistory();
    const res = await restrict(['professor'], 'professors');
    chai.expect(res).to.deep.equal({ status: 200, value: true, filter: { $and: [{ name: 'a' }] } });
    chai.expect(stubSchedules.callCount).to.equal(0);

    // none
    stubSchedules.resolves({ status: 200, value: [] });
    const resNone = await restrict(['professor'], 'students');
    const noStudents = { $or: [{ 'schedules.id': { $in: [] } }, { 'groups.id': { $in: [] } }] };
    chai.expect(resNone.filter).to.deep.equal(getSeen(noStudents));
    const resNoGroups = await restrict(['professor'], 'groups');
    chai.expect(resNoGroups.filter).to.deep.equal(getSeen({ $or: [{ id: { $in: [] } }] }));

    // they can not be read
    stubSchedules.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await restrict(['professor'], 'students')).status).to.equal(500);
    chai.expect((await restrict(['professor'], 'groups')).status).to.equal(500);
  });

  /**
   * a member with both roles sees what each of them sees, in any order of the roles
   */
  it('should restrict the lists of a professor that is also a student', async () => {
    const ofSchedules = [{ 'schedules.id': { $in: ['s1', 's2', 's3'] } }, { 'groups.id': { $in: ['g1', 'g2'] } }];
    for (const roles of [
      ['student', 'professor'],
      ['professor', 'student'],
    ]) {
      for (const [serviceName, listFilter, reads] of [
        ['students', { $or: [{ id: 'user1' }, ...ofSchedules] }, 1],
        ['professors', null, 0],
        ['groups', { $or: [{ 'students.id': 'user1' }, { id: { $in: ['g1', 'g2'] } }] }, 1],
        [
          'schedules',
          { $or: [{ 'professors.id': 'user1' }, { 'students.id': 'user1' }, { 'groups.students.id': 'user1' }] },
          0,
        ],
      ]) {
        stubSchedules.resetHistory();
        const res = await restrict(roles, serviceName);
        const expected = listFilter ? getSeen(listFilter) : { $and: [{ name: 'a' }] };
        chai.expect(res.filter, serviceName).to.deep.equal(expected);
        chai.expect(stubSchedules.callCount, serviceName).to.equal(reads);
      }
    }
  });

  /**
   * one object (its details): allowed when the list of the same roles has it (the same filter, checked in memory)
   */
  it('should allow one object as in the list', async () => {
    const isAllowed = async (roles, serviceName, obj) => {
      return await RolesPermissions.isAllowed(obj, serviceName, { ..._ctx, roles });
    };
    const ofUser = { id: 'g8', students: [{ id: 'user2' }, { id: 'user1' }] }; // user1 is one of its students
    const ofOther = { id: 'g9', students: [{ id: 'user2' }] };
    const ofProfessor = { id: 'g1', students: [{ id: 'user2' }] }; // a group of the schedules of user1

    for (const [roles, serviceName, obj, expected] of [
      // the groups: where it is a student, the ones of its schedules
      [['student'], 'groups', ofUser, true],
      [['student'], 'groups', ofOther, false],
      [['student'], 'groups', ofProfessor, false],
      [['student'], 'groups', { id: 'user1' }, false], // without students
      [['professor'], 'groups', ofProfessor, true],
      [['professor'], 'groups', ofUser, false],
      [['student', 'professor'], 'groups', ofUser, true],
      [['student', 'professor'], 'groups', ofProfessor, true],
      [['student', 'professor'], 'groups', ofOther, false],

      // the schedules: where it is a student, where one of its groups is, where it is a professor
      [['student'], 'schedules', { id: 's1', students: [{ id: 'user1' }] }, true],
      [['student'], 'schedules', { id: 's1', groups: [{ id: 'g1' }, ofUser] }, true],
      [['student'], 'schedules', { id: 's1', groups: [ofOther], professors: [{ id: 'user1' }] }, false],
      [['professor'], 'schedules', { id: 's1', professors: [{ id: 'user1' }] }, true],
      [['professor'], 'schedules', { id: 's1', students: [{ id: 'user1' }] }, false],

      // all the professors for a professor, only the ones of its schedules for a student
      [['professor'], 'professors', { id: 'user9' }, true],
      [['student'], 'professors', { id: 'user3' }, true],
      [['student'], 'professors', { id: 'user9' }, false],

      // an admin and a call of a service: everything; another role: nothing
      [['admin'], 'groups', ofOther, true],
      [undefined, 'groups', ofOther, true],
      [['portal-admin'], 'groups', ofUser, false],
      [[], 'schedules', { id: 's1', students: [{ id: 'user1' }] }, false],

      // one that does not exist
      [['student'], 'groups', undefined, false],
      [['admin'], 'groups', undefined, false],
    ]) {
      const res = await isAllowed(roles, serviceName, obj);
      chai
        .expect(res, `${roles} ${serviceName} ${JSON.stringify(obj)}`)
        .to.deep.equal({ status: 200, value: expected });
    }

    // what it sees can not be read
    stubSchedules.resolves({ status: 503, error: { message: 'Database failure' } });
    chai.expect((await isAllowed(['professor'], 'groups', ofProfessor)).status).to.equal(503);

    // a filter that can not be checked in memory (a user without an id): refused, never allowed by mistake
    const ctxNoUser = { ..._ctx, userID: undefined, roles: ['student'] };
    const failure = await RolesPermissions.isAllowed(ofUser, 'groups', ctxNoUser).catch((e) => e);
    chai.expect(failure.message).to.equal('The filter of the field students.id can not be checked in memory');
  });

  /**
   * a student sees no email but its own: of the professors (in their list and in its schedules), of the other students
   * (in its groups, its schedules and their groups); the class, the locations and the groups of its schedules are seen
   */
  it('should hide the emails from a student', async () => {
    const getStudents = () => [getPerson('user1'), getPerson('user2')];
    const group = { id: 'g1', students: getStudents() };
    const schedule = {
      id: 's1',
      class: { id: 'c1', name: 'Math' },
      schedules: [{ location: { id: 'l1', name: 'Room' } }],
      professors: [getPerson('user3')],
      students: getStudents(),
      groups: [{ id: 'g2', students: getStudents() }, { id: 'g5' }],
    };

    // call
    const resProfessors = await filterValues(['student'], 'professors', [getPerson('user3')]);
    await filterValues(['student'], 'groups', [group]);
    await filterValues(['student'], 'schedules', [schedule]);
    const resStudents = await filterValues(['student'], 'students', [getPerson('user1')]);

    // check
    const students = [getPerson('user1'), getPersonNoEmail('user2')];
    chai.expect(resProfessors.value).to.deep.equal([getPersonNoEmail('user3')]);
    chai.expect(group).to.deep.equal({ id: 'g1', students });
    chai.expect(schedule).to.deep.equal({
      id: 's1',
      class: { id: 'c1', name: 'Math' },
      schedules: [{ location: { id: 'l1', name: 'Room' } }],
      professors: [getPersonNoEmail('user3')],
      students,
      groups: [{ id: 'g2', students }, { id: 'g5' }],
    });
    chai.expect(resStudents.value).to.deep.equal([getPerson('user1')]);

    // case: a projection without the id of the students (not known to be the current user), without their users
    const partial = { students: [{ user: { email: 'user1@testdomain.test' } }, { id: 'user2' }] };
    await filterValues(['student'], 'groups', [partial]);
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
    const res = await filterValues(['student'], 'groups', getGroups());
    chai.expect(res.value).to.deep.equal(getGroups());
    chai.expect(stubSettings.callCount).to.equal(1);
    chai.expect(stubSettings.firstCall.args[0]).to.equal('school1');

    // hide, or a value that is not known: only itself, also in the groups of a schedule; the professors are seen
    for (const classmates of ['hide', undefined]) {
      stubSettings.resolves({ status: 200, value: { classmates } });
      const resHide = await filterValues(['student'], 'groups', getGroups());
      chai.expect(resHide.value).to.deep.equal([
        { id: 'g1', students: [{ id: 'user1' }] },
        { id: 'g2', students: [{ id: 'user1' }] },
      ]);
      const resSchedule = await filterValues(['student'], 'schedules', [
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

    // the students only in the groups of a schedule: the setting is read once; without students, a professor: it is not
    stubSettings.resetHistory();
    await filterValues(['student'], 'schedules', [
      { id: 's1', groups: getGroups() },
      { id: 's2', groups: getGroups() },
    ]);
    chai.expect(stubSettings.callCount).to.equal(1);
    await filterValues(['student'], 'groups', [{ id: 'g1' }, { id: 'g2', students: [] }]);
    await filterValues(['student'], 'schedules', [{ id: 's1', students: [], groups: [{ id: 'g1', students: [] }] }]);
    await filterValues(['student'], 'schedules', [{ id: 's1', professors: [{ id: 'user3' }] }]);
    await filterValues(['professor'], 'schedules', [{ id: 's1', groups: getGroups() }]);
    chai.expect(stubSettings.callCount).to.equal(1);

    // it can not be read
    stubSettings.resolves({ status: 500, error: { message: 'Database failure' } });
    chai.expect((await filterValues(['student'], 'groups', getGroups())).status).to.equal(500);
    const resFailed = await filterValues(['student'], 'schedules', [{ id: 's1', groups: getGroups() }]);
    chai.expect(resFailed.status).to.equal(500);
  });

  /**
   * a professor sees everything in its schedules and in their groups (all the students, whatever the setting of the
   * school, and the emails), the professors and its students with their emails; nothing is read
   */
  it('should show everything to a professor', async () => {
    stubSettings.resolves({ status: 200, value: { classmates: 'hide' } });
    const getSchedule = () => ({
      id: 's1',
      students: [getPerson('user2')],
      groups: [{ id: 'g1', students: [getPerson('user2'), getPerson('user3')] }],
      professors: [getPerson('user1'), getPerson('user4')],
    });

    // call
    const res = await filterValues(['professor'], 'schedules', [getSchedule()]);
    chai.expect(res.value).to.deep.equal([getSchedule()]);
    const resGroups = await filterValues(['professor'], 'groups', getSchedule().groups);
    chai.expect(resGroups.value).to.deep.equal(getSchedule().groups);
    for (const serviceName of ['students', 'professors']) {
      const resPeople = await filterValues(['professor'], serviceName, [getPerson('user2')]);
      chai.expect(resPeople.value).to.deep.equal([getPerson('user2')]);
    }

    // a projection without the ids of the professors: all its schedules are the ones where it is a professor
    const partial = { id: 's1', students: [getPerson('user2')], professors: [{ user: { name: 'a' } }] };
    const resPartial = await filterValues(['professor'], 'schedules', [partial]);
    chai.expect(resPartial.value[0].students).to.deep.equal([getPerson('user2')]);
    chai.expect(stubSettings.callCount + stubSchedules.callCount).to.equal(0);
  });

  /**
   * a professor that is also a student: everything in the schedules where it is a professor and in their groups; in the
   * other ones what a student sees; which schedule it teaches is known from the schedule, which group from one more read
   * of its schedules (only when the groups have students)
   */
  it('should show the schedules of a professor that is also a student', async () => {
    const getSchedule = (id, professorID) => ({
      id,
      students: [getPerson('user1'), getPerson('user2')],
      professors: [getPerson(professorID)],
    });
    const students = [getPerson('user1'), getPersonNoEmail('user2')];

    for (const roles of [
      ['student', 'professor'],
      ['professor', 'student'],
    ]) {
      // the schedule s1 has it in its professors, the schedule s9 has not
      const res = await filterValues(roles, 'schedules', [getSchedule('s1', 'user1'), getSchedule('s9', 'user4')]);
      const notTaught = { id: 's9', students, professors: [getPersonNoEmail('user4')] };
      chai.expect(res.value).to.deep.equal([getSchedule('s1', 'user1'), notTaught]);

      // the group g1 is of its schedules (everything), the group g9 is not (what a student sees), and one without id
      stubSchedules.resetHistory();
      const getGroup = (id) => ({ id, students: [getPerson('user2')] });
      const resGroups = await filterValues(roles, 'groups', [getGroup('g1'), getGroup('g9'), getGroup(undefined)]);
      const asStudent = [getPersonNoEmail('user2')];
      const expected = [getGroup('g1'), { id: 'g9', students: asStudent }, { id: undefined, students: asStudent }];
      chai.expect(resGroups.value).to.deep.equal(expected);
      chai.expect(stubSchedules.callCount).to.equal(1);
      chai.expect(stubSchedules.lastCall.args[0]).to.equal(professorGroupsSearch);

      // groups without students: nothing is read
      await filterValues(roles, 'groups', [
        { id: 'g9', name: 'G9' },
        { id: 'g8', students: [] },
      ]);
      chai.expect(stubSchedules.callCount).to.equal(1);

      // the professors and its students: with their emails
      const resProfessors = await filterValues(roles, 'professors', [getPerson('user4')]);
      chai.expect(resProfessors.value).to.deep.equal([getPerson('user4')]);

      // a projection without the ids of the professors: not known to be one that it teaches, what a student sees
      const partial = { id: 's1', students: [getPerson('user2')], professors: [{ user: { name: 'a' } }] };
      const resPartial = await filterValues(roles, 'schedules', [partial]);
      chai.expect(resPartial.value[0].students).to.deep.equal([getPersonNoEmail('user2')]);
    }

    // its schedules can not be read
    stubSchedules.resolves({ status: 500, error: { message: 'Database failure' } });
    const resFailed = await filterValues(['student', 'professor'], 'groups', [
      { id: 'g1', students: [getPerson('user2')] },
    ]);
    chai.expect(resFailed.status).to.equal(500);
  });

  /**
   * every place of people in the groups and in the schedules (the references of their getConfig, also the students of the
   * groups of a schedule) is filtered: a place that is added and forgotten would show the emails of the other students
   */
  it('should filter every place of people of the services', async () => {
    const peopleServices = [StudentsRest, ProfessorsRest];
    const getName = (fieldName) => fieldName.replace('[]', '');

    // the references of each service: the config that it gives to the database utils
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });
    const references = {};
    for (const [serviceName, service] of [
      ['groups', GroupsService],
      ['schedules', SchedulesService],
    ]) {
      await service.getAll({ filter: {} }, _ctx);
      references[serviceName] = stubGetAll.lastCall.args[0].references;
    }

    // an object with another person (with its email) in every list of people, also inside a referenced group
    const getObj = (serviceName) => {
      const obj = { id: 'x1' };
      for (const { fieldName, service, projection } of references[serviceName]) {
        if (peopleServices.includes(service)) {
          obj[getName(fieldName)] = [getPerson('user2')];
        }
        const groupReferences = service === GroupsRest ? references.groups : [];
        const inside = groupReferences.filter(
          (r) => peopleServices.includes(r.service) && projection[getName(r.fieldName)]
        );
        if (inside.length) {
          const group = { id: 'g1' };
          inside.forEach((r) => (group[getName(r.fieldName)] = [getPerson('user2')]));
          obj[getName(fieldName)] = [group];
        }
      }
      return obj;
    };
    const schedule = getObj('schedules');
    chai.expect(Object.keys(schedule)).to.have.members(['id', 'professors', 'groups', 'students']);
    chai.expect(Object.keys(schedule.groups[0])).to.have.members(['id', 'students']);

    // a student, the setting show: the other people are seen without their emails
    for (const serviceName of ['groups', 'schedules']) {
      const obj = getObj(serviceName);
      await filterValues(['student'], serviceName, [obj]);
      chai.expect(JSON.stringify(obj), serviceName).to.not.include('user2@testdomain.test');
      chai.expect(JSON.stringify(obj), serviceName).to.include('Name user2');
    }

    // a student, the setting hide: no other student (the professors are seen)
    stubSettings.resolves({ status: 200, value: { classmates: 'hide' } });
    const hidden = getObj('schedules');
    await filterValues(['student'], 'schedules', [hidden]);
    chai.expect(hidden.students).to.deep.equal([]);
    chai.expect(hidden.groups[0].students).to.deep.equal([]);
    chai.expect(hidden.professors).to.deep.equal([getPersonNoEmail('user2')]);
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

    // the other students and the emails of the professors: also in an or, by a position, in a translation, by a part of
    // them, by what has them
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
        'professors.user.email',
        'professors',
      ]) {
        chai.expect(await sort(roles, 'schedules', field), field).to.equal(400);
      }
    }
    const res = await restrict(['student'], 'groups', { sort: { 'students.id': 1 } });
    chai.expect(res.error.message).to.equal('The list can not be searched or sorted by "students.id"');

    // the emails of the professors, for a student
    chai.expect(await search(['student'], 'professors', { 'user.email': /a/i })).to.equal(400);
    chai.expect(await sort(['student'], 'professors', 'user.email')).to.equal(400);
    chai.expect(stubSchedules.callCount + stubSettings.callCount).to.equal(0);

    // what it sees, and a field with a similar name
    chai.expect(await search(['student'], 'schedules', { 'professors.user.name': /a/i })).to.equal(200);
    chai.expect(await search(['student'], 'schedules', { 'groups.name': /a/i })).to.equal(200);
    chai.expect(await search(['student'], 'students', { 'user.email': /a/i })).to.equal(200);
    chai.expect(await sort(['student'], 'professors', 'user.name')).to.equal(200);
    chai.expect(await sort(['student'], 'groups', 'studentsCount')).to.equal(200);
    chai.expect(await sort(['student'], 'groups', 'student')).to.equal(200);
    chai.expect(await sort(['professor'], 'schedules', 'students.user.email')).to.equal(200);
    chai.expect(await sort(['professor'], 'groups', 'students.user.email')).to.equal(200);
    chai.expect(await sort(['professor'], 'students', 'user.email')).to.equal(200);
    chai.expect(await sort(['professor'], 'professors', 'user.email')).to.equal(200);
    chai.expect(await sort(['student', 'professor'], 'professors', 'user.email')).to.equal(200);
    chai.expect((await RolesPermissions.restrict({}, 'groups', { ..._ctx, roles: ['student'] })).status).to.equal(200);
  });

  /**
   * the fields that a client does not show, by the roles in each school and by the place of the people: a student no
   * email but its own; a student that is also a professor nothing (it sees the emails where it is a professor)
   */
  it('should tell a client the fields that are hidden', async () => {
    const email = ['user.email'];
    const ofStudent = {
      students: email,
      professors: email,
      'groups.students': email,
      'schedules.professors': email,
      'schedules.students': email,
      'schedules.groups.students': email,
    };
    for (const [roles, hideFields] of [
      [['student'], ofStudent],
      [['student', 'portal-admin', 'other'], ofStudent],
      [['professor'], {}],
      [['student', 'professor'], {}],
      [['professor', 'student'], {}],
      [['admin'], {}],
      [['student', 'admin'], {}],
      [['portal-admin'], {}],
      [[], {}],
      [undefined, {}],
    ]) {
      const res = RolesPermissions.addHideFields([{ id: 'school1', roles }]);
      chai.expect(res, JSON.stringify(roles)).to.deep.equal([{ id: 'school1', roles, hideFields }]);
    }
    chai.expect(RolesPermissions.addHideFields(undefined)).to.deep.equal([]);
  });
});
