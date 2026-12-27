/**
 * roles permissions: what a member of a school sees of it, by its roles in the school of the request (_ctx.roles)
 * - admin: everything
 * - professor: all the professors, with their emails; the schedules where it is a professor and their groups, with
 *   everything in them; the students of these schedules (in them, or in one of their groups), with their emails
 * - student: itself; the professors of its schedules, without their emails; the groups where it is a student; the
 *   schedules where it is a student (in them, or in one of its groups), where it sees the professors without their
 *   emails; in its groups and its schedules, the other students only by the setting of the school (classmates), never
 *   their emails
 * - another role (portal-admin), or a member without roles: nothing
 * a member with several roles sees what each of them sees: everything where it is a professor, what a student sees in
 * the others
 *
 * each list has its own object (Students, Professors, Groups, Schedules), with the same three functions:
 * - getFilter: before the read, the filter of the objects that the caller sees
 * - getHiddenFields: before the read, the fields that a search or a sort can not use (they would tell what is not seen)
 * - filterValues: after the read, removes from the objects what the caller does not see in them
 * the services call them by restrict (before the read of a list) and filterAllowedValues (after the read); the details of
 * one object by isAllowed (its getFilter on the object of the cache) and filterAllowedValues
 *
 * _ctx.roles is set only by the users-auth middleware (a request of a user): a call of another service, or in the same
 * process, has none and is not restricted
 *
 * the examples of this file are about this school, with the students jane, john and mary, and the professor david:
 *   the group A:       { id: 'A', students: [jane, john] }
 *   the group B:       { id: 'B', students: [mary] }
 *   the schedule math: { id: 'math', professors: [david], groups: [A], students: [mary] }
 * a person is { id: 'jane', user: { name: 'Jane', email: 'jane@test.test' } }
 * a student also has the groups and the schedules that have it (extra, in the students of a schedule):
 *   the student jane:  { id: 'jane', groups: [A], schedules: [] }
 *   the student mary:  { id: 'mary', groups: [B], schedules: [math] }
 */
const CommonUtils = require('../core/utils/common.utils.js');

const UsersConstants = require('./users/users.constants.js');
const SchoolsRest = require('./rest/schools.rest.js');
const StudentsRest = require('./rest/students.rest.js');
const SchedulesRest = require('./rest/schedules.rest.js');

const { Admin, Professor, Student } = UsersConstants.Roles;

const Private = {
  // the filter of no object
  Nothing: { id: { $in: [] } },

  /**
   * if what the caller sees is restricted by its roles: not for a call of another service (it has no roles), nor for an
   * admin of the school
   */
  isRestricted: (_ctx) => {
    return !!_ctx.roles && !_ctx.roles.includes(Admin);
  },

  /**
   * if the caller has a role in the school
   */
  hasRole: (_ctx, role) => {
    return _ctx.roles.includes(role);
  },

  /**
   * the filter of the objects of at least one of these filters (none: nothing is seen)
   * example: [{ 'students.id': 'jane' }, { 'groups.students.id': 'jane' }]
   *   returns { $or: [{ 'students.id': 'jane' }, { 'groups.students.id': 'jane' }] }
   */
  getAnyOf: (filters) => {
    return filters.length ? { $or: filters } : Private.Nothing;
  },

  /**
   * if an object matches a filter of a list (its getFilter), checked in memory as the database does it
   * obj: the object with all its fields
   * only the forms that these filters have: a field with a text, a field with a list of texts ($in), at least one of
   * several filters ($or); another form is an error, so nothing is allowed by mistake
   * example: the group A, { $or: [{ 'students.id': 'jane' }, { id: { $in: ['B'] } }] }: true, jane is one of its students
   * example: the group B, { $or: [{ 'students.id': 'jane' }] }: false
   */
  isMatching: (obj, filter) => {
    return Object.entries(filter).every(([field, expected]) => {
      if (field === '$or') {
        return expected.some((oneFilter) => Private.isMatching(obj, oneFilter));
      }

      // the values of the field in the object, and the ones that match
      // example: 'students.id' of the group A: ['jane', 'john']
      const values = CommonUtils.getValues(obj, field);
      const allowed = typeof expected === 'string' ? [expected] : expected?.$in;
      if (field.startsWith('$') || !Array.isArray(allowed)) {
        throw new Error(`The filter of the field ${field} can not be checked in memory`);
      }
      const allowedValues = new Set(allowed);
      return values.some((value) => allowedValues.has(value));
    });
  },

  /**
   * the schedules where the current user is a professor, with these fields (one read of the schedules)
   * example: david asks for 'id,groups.id'
   *   returns { status: 200, value: [{ id: 'math', groups: [{ id: 'A' }] }] }
   */
  getProfessorSchedules: async (fields, _ctx) => {
    const search = `professors.id=string(${_ctx.userID})&projection=${fields}`;
    return await SchedulesRest.getAll(search, _ctx);
  },

  /**
   * the groups of the professor's schedules (the same read as getProfessorSchedules)
   * example: david asks: ['A'] (the group of math)
   * returns { status, value: [ ids ] } or { status, error }
   */
  getProfessorGroupsIDs: async (_ctx) => {
    const rSchedules = await Private.getProfessorSchedules('groups.id', _ctx);
    if (rSchedules.error) {
      return rSchedules;
    }
    const groupsIDs = rSchedules.value.flatMap((schedule) => CommonUtils.getValues(schedule, 'groups.id'));
    return { status: 200, value: [...new Set(groupsIDs)] };
  },

  /**
   * the schedules where the current user is a student, with these fields: the ones where it is added (an extra student),
   * or one of its groups is; they are taken from its own record (one read of the students, one of the schedules)
   * example: jane asks for 'professors.id'
   *   its record is { id: 'jane', groups: [{ id: 'A' }], schedules: [] }
   *   the schedules with the id [] or with one of the groups ['A']: math
   *   returns { status: 200, value: [{ professors: [{ id: 'david' }] }] }
   */
  getStudentSchedules: async (fields, _ctx) => {
    // its record: the schedules where it is added, and its groups (none: it is not a student of the school yet)
    const rStudent = await StudentsRest.getOne(_ctx.userID, { 'schedules.id': 1, 'groups.id': 1 }, _ctx);
    if (rStudent.status === 404) {
      return { status: 200, value: [] };
    }
    if (rStudent.error) {
      return rStudent;
    }
    const schedulesIDs = CommonUtils.getValues(rStudent.value, 'schedules.id');
    const groupsIDs = CommonUtils.getValues(rStudent.value, 'groups.id');
    if (!schedulesIDs.length && !groupsIDs.length) {
      return { status: 200, value: [] };
    }

    // the schedules with one of these ids, or with one of these groups (the ids are written as JSON: they stay texts)
    const filter = { $or: [{ id: { $in: schedulesIDs } }, { 'groups.id': { $in: groupsIDs } }] };
    const search = `filter=${encodeURIComponent(JSON.stringify(filter))}&projection=${fields}`;
    return await SchedulesRest.getAll(search, _ctx);
  },

  /**
   * remove the emails of these people; the current user keeps its own
   * example: jane sees [jane, john]: jane keeps its email, john is { id: 'john', user: { name: 'John' } }
   */
  removeEmails: (people, userID) => {
    for (const person of people) {
      if (person.id !== userID) {
        CommonUtils.removeField(person, 'user.email');
      }
    }
  },

  /**
   * the other students in these objects (groups, schedules, the groups of a schedule): only when the setting of the
   * school shows them (classmates), and never their emails; the current user always sees itself. The setting is read
   * once, and only when the objects have students in the answer
   * example: jane sees the group A, its students are [jane, john]
   *   the setting classmates is 'show': [jane, john without its email]
   *   the setting classmates is 'hide': [jane]
   * returns { status, value: true } or { status, error }
   */
  filterClassmates: async (owners, _ctx) => {
    // the objects with students in the answer (a projection can leave them out)
    // example: jane asks for the groups with only their names: none, the setting is not read
    const withStudents = owners.filter((owner) => owner.students?.length);
    if (!withStudents.length) {
      return { status: 200, value: true };
    }

    // the setting of the school
    // example: { removedMembers: 'keep', classmates: 'show' }
    const rSettings = await SchoolsRest.getSettings(_ctx.tenantID, _ctx);
    if (rSettings.error) {
      return rSettings;
    }
    const showsClassmates = rSettings.value.classmates === SchoolsRest.Constants.Settings.Classmates.Show;

    // the other students: by the setting, without their emails
    for (const owner of withStudents) {
      if (!showsClassmates) {
        owner.students = owner.students.filter((student) => student.id === _ctx.userID);
      }
      Private.removeEmails(owner.students, _ctx.userID);
    }
    return { status: 200, value: true };
  },

  /**
   * the fields that a client does not show (the columns of its tables), in each place of people, for the roles of a
   * school: only a student that is not a professor hides some (a professor sees the emails where it is a professor)
   * example: ['student']: the emails everywhere
   * example: ['student', 'professor']: nothing
   */
  getHideFields: (roles) => {
    if (roles.includes(Admin) || roles.includes(Professor) || !roles.includes(Student)) {
      return {};
    }

    // a student sees no email but its own
    return {
      students: ['user.email'],
      professors: ['user.email'],
      'groups.students': ['user.email'],
      'schedules.professors': ['user.email'],
      'schedules.students': ['user.email'],
      'schedules.groups.students': ['user.email'],
    };
  },
};

/**
 * the students: a student sees itself, a professor the students of its schedules, with their emails
 */
const Students = {
  /**
   * the filter of the students that the caller sees
   * returns { status, value: filter } or { status, error }
   */
  getFilter: async (_ctx) => {
    const filters = [];

    // a student: itself
    // example: jane asks: { id: 'jane' }
    if (Private.hasRole(_ctx, Student)) {
      filters.push({ id: _ctx.userID });
    }

    // a professor: the students of its schedules, found by the schedules and the groups that they have
    // example: david asks: its schedule is math, with the group A
    //   { 'schedules.id': { $in: ['math'] } } (mary) and { 'groups.id': { $in: ['A'] } } (jane and john)
    if (Private.hasRole(_ctx, Professor)) {
      const rSchedules = await Private.getProfessorSchedules('id,groups.id', _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      const schedulesIDs = rSchedules.value.map((schedule) => schedule.id);
      const groupsIDs = rSchedules.value.flatMap((schedule) => CommonUtils.getValues(schedule, 'groups.id'));
      const uniqueGroupsIDs = [...new Set(groupsIDs)];
      filters.push({ 'schedules.id': { $in: schedulesIDs } }, { 'groups.id': { $in: uniqueGroupsIDs } });
    }

    return { status: 200, value: Private.getAnyOf(filters) };
  },

  /**
   * the fields that a search or a sort can not use: none (a student sees only itself, a professor all the fields of its
   * students)
   */
  getHiddenFields: (_ctx) => {
    return [];
  },

  /**
   * remove what the caller does not see: nothing (a student sees only itself, a professor all the fields of its students)
   * returns { status, value: true }
   */
  filterValues: async (students, _ctx) => {
    return { status: 200, value: true };
  },
};

/**
 * the professors: a professor sees all of them, with their emails; a student the professors of its schedules, without
 * their emails
 */
const Professors = {
  /**
   * the filter of the professors that the caller sees (null: all of them)
   * returns { status, value: filter } or { status, error }
   */
  getFilter: async (_ctx) => {
    // a professor: all of them
    if (Private.hasRole(_ctx, Professor)) {
      return { status: 200, value: null };
    }

    // a student: the professors of the schedules where it is added, or one of its groups is (its own record)
    // example: jane asks: math (by its group A) has david, { id: { $in: ['david'] } }
    if (Private.hasRole(_ctx, Student)) {
      const rSchedules = await Private.getStudentSchedules('professors.id', _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      const professorsIDs = rSchedules.value.flatMap((schedule) => CommonUtils.getValues(schedule, 'professors.id'));
      const uniqueProfessorsIDs = [...new Set(professorsIDs)];
      return { status: 200, value: { id: { $in: uniqueProfessorsIDs } } };
    }

    // another role: none
    return { status: 200, value: Private.Nothing };
  },

  /**
   * the fields that a search or a sort can not use: the emails, for a caller that is not a professor
   */
  getHiddenFields: (_ctx) => {
    return Private.hasRole(_ctx, Professor) ? [] : ['user.email'];
  },

  /**
   * remove what the caller does not see: the emails, for a caller that is not a professor
   * example: jane sees david: { id: 'david', user: { name: 'David' } }
   * returns { status, value: true }
   */
  filterValues: async (professors, _ctx) => {
    if (!Private.hasRole(_ctx, Professor)) {
      Private.removeEmails(professors, _ctx.userID);
    }
    return { status: 200, value: true };
  },
};

/**
 * the groups: a student sees the ones where it is a student, with the other students by the setting of the school and
 * never their emails; a professor the groups of its schedules, with everything in them
 */
const Groups = {
  /**
   * the filter of the groups that the caller sees
   * returns { status, value: filter } or { status, error }
   */
  getFilter: async (_ctx) => {
    const filters = [];

    // a student: the groups where it is a student
    // example: jane asks: { 'students.id': 'jane' } (the group A)
    if (Private.hasRole(_ctx, Student)) {
      filters.push({ 'students.id': _ctx.userID });
    }

    // a professor: the groups of its schedules (one read of the schedules)
    // example: david asks: { id: { $in: ['A'] } } (the group of math)
    if (Private.hasRole(_ctx, Professor)) {
      const rGroups = await Private.getProfessorGroupsIDs(_ctx);
      if (rGroups.error) {
        return rGroups;
      }
      filters.push({ id: { $in: rGroups.value } });
    }

    return { status: 200, value: Private.getAnyOf(filters) };
  },

  /**
   * the fields that a search or a sort can not use: for a student, the students (they are seen only by the setting of
   * the school)
   */
  getHiddenFields: (_ctx) => {
    return Private.hasRole(_ctx, Student) ? ['students'] : [];
  },

  /**
   * remove what the caller does not see, in the groups that are not of its schedules (where it is a student): the other
   * students by the setting of the school, and their emails
   * example: jane sees the group A, the setting classmates is 'show': [jane, john without its email]
   * example: david sees the group A: everything
   * returns { status, value: true } or { status, error }
   */
  filterValues: async (groups, _ctx) => {
    // a professor that is not a student: all the groups that it sees are of its schedules
    if (Private.hasRole(_ctx, Professor) && !Private.hasRole(_ctx, Student)) {
      return { status: 200, value: true };
    }

    // nothing to remove: no students in the answer (a projection can leave them out)
    const withStudents = groups.filter((group) => group.students?.length);
    if (!withStudents.length) {
      return { status: 200, value: true };
    }

    // a student: what a student sees in all of them
    if (!Private.hasRole(_ctx, Professor)) {
      return await Private.filterClassmates(withStudents, _ctx);
    }

    // a student that is also a professor: everything in the groups of its schedules (one more read of its schedules),
    // what a student sees in the others
    // example: jane is a student of the group A, and a professor of a schedule with the group B: the group B has everything
    const rGroups = await Private.getProfessorGroupsIDs(_ctx);
    if (rGroups.error) {
      return rGroups;
    }
    const taughtIDs = new Set(rGroups.value);
    const attended = withStudents.filter((group) => !taughtIDs.has(group.id));
    return await Private.filterClassmates(attended, _ctx);
  },
};

/**
 * the schedules: a professor sees the ones where it is a professor, with everything in them; a student the ones where it
 * is a student (in them, or in one of its groups), with the professors without their emails and the other students by
 * the setting of the school, never their emails; both see the class, the locations, the groups
 */
const Schedules = {
  /**
   * the filter of the schedules that the caller sees
   * returns { status, value: filter }
   */
  getFilter: async (_ctx) => {
    const filters = [];

    // a professor: the schedules where it is a professor
    // example: david asks: { 'professors.id': 'david' } (math)
    if (Private.hasRole(_ctx, Professor)) {
      filters.push({ 'professors.id': _ctx.userID });
    }

    // a student: the schedules where it is a student, or one of its groups is
    // example: jane asks: { 'students.id': 'jane' } (none) or { 'groups.students.id': 'jane' } (math, by its group A)
    if (Private.hasRole(_ctx, Student)) {
      filters.push({ 'students.id': _ctx.userID }, { 'groups.students.id': _ctx.userID });
    }

    return { status: 200, value: Private.getAnyOf(filters) };
  },

  /**
   * the fields that a search or a sort can not use: for a student, the emails of the professors and the students
   */
  getHiddenFields: (_ctx) => {
    return Private.hasRole(_ctx, Student) ? ['professors.user.email', 'students', 'groups.students'] : [];
  },

  /**
   * if the current user is a professor of a schedule; without the ids of the professors in the answer (a projection), it
   * is known only for a caller that is not a student: all the schedules that it sees are the ones where it is a professor
   * example: david and math: true
   * example: jane (a student, and also a professor of another schedule) and math: false
   */
  isProfessorOf: (schedule, _ctx) => {
    if (!Private.hasRole(_ctx, Professor)) {
      return false;
    }
    if (!Private.hasRole(_ctx, Student)) {
      return true;
    }

    const professorsIDs = CommonUtils.getValues(schedule, 'professors.id');
    return professorsIDs.includes(_ctx.userID);
  },

  /**
   * remove what the caller does not see, in the schedules where it is not a professor (where it is a student)
   * returns { status, value: true } or { status, error }
   */
  filterValues: async (schedules, _ctx) => {
    // the schedules where it is a professor have everything, the others are the ones where it is a student
    // example: david sees math: everything
    // example: jane sees math: as a student
    const attended = schedules.filter((schedule) => !Schedules.isProfessorOf(schedule, _ctx));

    // the professors, without their emails
    // example: jane sees math: david without its email
    for (const schedule of attended) {
      Private.removeEmails(schedule.professors || [], _ctx.userID);
    }

    // the other students, of the schedules and of their groups: by the setting of the school, without their emails
    // example: jane sees math: its students [mary], the students of its group A [jane, john]
    const groups = attended.flatMap((schedule) => schedule.groups || []);
    return await Private.filterClassmates([...attended, ...groups], _ctx);
  },
};

// the functions of each list, by the name of its service
const Lists = {
  students: Students,
  professors: Professors,
  groups: Groups,
  schedules: Schedules,
};

/**
 * before the read: a search or a sort by what is not seen would tell it (who is in a group, the email of a student)
 */
const Search = {
  /**
   * the fields of the search and of the sort of a request
   * example: the search is { $and: [{ name: 'A' }, { $or: [{ status: 'active' }, { 'students.id': 'john' }] }] }
   *   and the sort is { description: 1 }
   *   returns ['name', '$or', 'status', 'students.id', 'description']
   */
  getFields: ({ filter, sort }) => {
    const fields = [];
    for (const condition of filter?.$and || []) {
      // the field of the condition, and the ones of its $or
      for (const part of [condition, ...(condition.$or || [])]) {
        const names = Object.keys(part);
        fields.push(...names);
      }
    }
    const sortFields = Object.keys(sort || {});
    return [...fields, ...sortFields];
  },

  /**
   * if a field of the request is a hidden field, is inside one, or has one inside it
   * example: the hidden field is 'students.user'
   *   'students.user' is hidden (the same field)
   *   'students.user.email' is hidden (inside it)
   *   'students' is hidden (it has the hidden field inside it)
   *   'students.id' and 'studentsCount' are not hidden
   */
  isHidden: (field, hiddenFields) => {
    // without the positions in a list and without the prefix of a translation
    // example: 'students.0.user' (the first student) and '_lang_en.students.user' are the field 'students.user'
    const names = field.split('.').filter((name) => !/^(\d+|_lang_.*)$/.test(name));

    // with a dot at the end only whole names are the same
    // example: 'studentsCount.' does not start with 'students.', 'studentsCount' starts with 'students'
    const path = `${names.join('.')}.`;
    return hiddenFields.some((hiddenField) => {
      const hiddenPath = `${hiddenField}.`;
      return path.startsWith(hiddenPath) || hiddenPath.startsWith(path);
    });
  },
};

const Public = {
  /**
   * if what the caller sees is restricted by its roles: not for a call of another service, nor for an admin of the school
   */
  isRestricted: (_ctx) => {
    return Private.isRestricted(_ctx);
  },

  /**
   * if an object is allowed for the caller: the same filter as the one of the list (its getFilter), checked in memory, so
   * an object of the cache is not read again
   * obj: the object with all its fields (undefined: it does not exist, it is not allowed)
   * example: jane asks for the group A: true, she is one of its students; for the group B: false
   * returns { status, value: isAllowed } or { status, error }
   */
  isAllowed: async (obj, serviceName, _ctx) => {
    if (!obj) {
      return { status: 200, value: false };
    }
    if (!Private.isRestricted(_ctx)) {
      return { status: 200, value: true };
    }

    const rFilter = await Lists[serviceName].getFilter(_ctx);
    if (rFilter.error) {
      return rFilter;
    }
    const isAllowed = !rFilter.value || Private.isMatching(obj, rFilter.value); // no filter: all of them
    return { status: 200, value: isAllowed };
  },

  /**
   * restrict a list to what the caller sees: the filter of the list (its getFilter) is added to the filter of the request;
   * a search or a sort by what the caller does not see is refused (400)
   * filter: { filter, projection, limit, skip, sort } (RestApiUtils.buildFilterFromReq), changed
   * serviceName: the service of the list
   * returns { status, value: isRestricted } or { status, error }; isRestricted is false when everything is seen
   */
  restrict: async (filter, serviceName, _ctx) => {
    // everything is seen: a call of another service, or an admin
    if (!Private.isRestricted(_ctx)) {
      return { status: 200, value: false };
    }
    const list = Lists[serviceName];

    // 1. the search and the sort have no field that the caller does not see
    // example: jane asks for the groups, the hidden fields are ['students']
    //   GET /groups?name=A is allowed, GET /groups?students.user.name=John is refused
    const hiddenFields = list.getHiddenFields(_ctx);
    const fields = Search.getFields(filter);
    const refusedField = fields.find((field) => Search.isHidden(field, hiddenFields));
    if (refusedField) {
      const msg = `The list can not be searched or sorted by "${refusedField}"`;
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // 2. the filter of the request, and the one of the list (none: all of them)
    // example: jane asks for GET /groups?name=A: { $and: [{ name: 'A' }, { $or: [{ 'students.id': 'jane' }] }] }
    const rFilter = await list.getFilter(_ctx);
    if (rFilter.error) {
      return rFilter;
    }
    if (rFilter.value) {
      filter.filter = { $and: [filter.filter, rFilter.value] };
    }
    return { status: 200, value: true };
  },

  /**
   * remove from the answer of a list (or of the details) what the caller does not see in its objects (its filterValues);
   * the objects are changed
   * returns { status, value: objs } or { status, error }
   */
  filterAllowedValues: async (objs, serviceName, _ctx) => {
    // everything is seen: a call of another service, or an admin
    if (!Private.isRestricted(_ctx)) {
      return { status: 200, value: objs };
    }

    const r = await Lists[serviceName].filterValues(objs, _ctx);
    if (r.error) {
      return r;
    }
    return { status: 200, value: objs };
  },

  /**
   * the schools of a user, each with the fields that a client does not show in its places of people (the emails)
   * example: the schools are [{ id: 'school1', roles: ['student'] }]
   *   returns [{ id: 'school1', roles: ['student'], hideFields: { 'groups.students': ['user.email'], ... } }]
   */
  addHideFields: (schools) => {
    return (schools || []).map((school) => {
      const hideFields = Private.getHideFields(school.roles || []);
      return { ...school, hideFields };
    });
  },
};

module.exports = { ...Public, Students, Professors, Groups, Schedules };
