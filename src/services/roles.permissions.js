/**
 * roles permissions: what a member of a school sees of it, by its roles (_ctx.roles). Who sees what is only in
 * config.roles.permissions.json (its words are explained in it), this applies it in two steps:
 * 1. restrict, before the read: adds the rules of the roles (show) to the filter of the list
 * 2. hide, after the read: removes from the answer the people that are not shown and the hidden fields (hideFields)
 * a member with several roles sees what each of them sees
 *
 * _ctx.roles is set only by the users-auth middleware (a request of a user): a call of another service, or in the same
 * process, has none and is not restricted
 *
 * the examples of this file are about this school, with the students jane, john and mary, and the professor david:
 *   the group A:       { id: 'A', students: [jane, john] }
 *   the group B:       { id: 'B', students: [mary] }
 *   the schedule math: { id: 'math', professors: [david], groups: [A], students: [mary] }
 * a person is { id: 'jane', user: { name: 'Jane', email: 'jane@test.test' } }
 */
const CommonUtils = require('../core/utils/common.utils.js');

const SchoolsRest = require('./rest/schools.rest.js');
const SchedulesRest = require('./rest/schedules.rest.js');
const { roles: Permissions } = require('./config.roles.permissions.json');

/**
 * the services that have a list, each from its own perspective; all the objects are found by their id
 * - people: the places of the people inside its objects (references of its getConfig), each with the field of their ids
 * - referencedBy: the places where the objects of the other services have its objects, each with the service and the
 *   field of their ids
 * - rest: where the service is read, for the ones that reference others
 */
const Services = {
  students: {
    people: {},
    referencedBy: {
      'schedules.students': { serviceName: 'schedules', field: 'students.id' },
      'schedules.groups.students': { serviceName: 'schedules', field: 'groups.students.id' },
    },
  },
  professors: {
    people: {},
    referencedBy: {
      'schedules.professors': { serviceName: 'schedules', field: 'professors.id' },
    },
  },
  groups: {
    people: {
      students: { field: 'students.id' },
    },
    referencedBy: {
      'schedules.groups': { serviceName: 'schedules', field: 'groups.id' },
    },
  },
  schedules: {
    people: {
      professors: { field: 'professors.id' },
      students: { field: 'students.id' },
      'groups.students': { field: 'groups.students.id' },
    },
    referencedBy: {},
    rest: SchedulesRest,
  },
};

// the words of a rule; another word shows nothing
const RuleWords = new Set(['is-current-user', 'contains-current-user']);

// the words of show (of the people inside an object) that depend on a setting of the school
// example: 'school-setting-classmates' shows the people when the setting 'classmates' of the school is 'show'
const SchoolSettings = {
  'school-setting-classmates': { name: 'classmates', value: SchoolsRest.Constants.Settings.Classmates.Show },
};

/**
 * before the read: the rules of the roles as a filter of the list
 */
const Rules = {
  /**
   * a field of the rule of a service: where the current user is, or null when the service does not have this field
   * returns { serviceName, userField, referenceFields }: the objects of the service serviceName that have the current
   * user in the field userField; when it is another service, the ids of the objects are in its fields referenceFields
   */
  getRuleField: (serviceName, name) => {
    // the object itself
    // example: the rule of the students is { "id": "is-current-user" }
    //   returns { serviceName: 'students', userField: 'id', referenceFields: [] }
    if (name === 'id') {
      return { serviceName, userField: 'id', referenceFields: [] };
    }

    // the people inside the objects of the service
    // example: the rule of the groups is { "students": "contains-current-user" }
    //   returns { serviceName: 'groups', userField: 'students.id', referenceFields: [] }
    const people = Services[serviceName].people[name];
    if (people) {
      return { serviceName, userField: people.field, referenceFields: [] };
    }

    // the people inside the objects of another service, that reference the objects of this one
    // example: the rule of the groups is { "schedules.professors": "contains-current-user" }
    //   the groups are referenced by the schedules (in 'groups.id'), which have people in 'professors'
    //   returns { serviceName: 'schedules', userField: 'professors.id', referenceFields: ['groups.id'] }
    const [otherName, ...placeNames] = name.split('.');
    const references = Object.values(Services[serviceName].referencedBy);
    const otherReferences = references.filter((reference) => reference.serviceName === otherName);
    const otherPeople = otherReferences.length ? Services[otherName].people[placeNames.join('.')] : null;
    if (otherPeople) {
      const referenceFields = otherReferences.map((reference) => reference.field);
      return { serviceName: otherName, userField: otherPeople.field, referenceFields };
    }
    return null;
  },

  /**
   * what a role sees of a list: { permissions, showsAll, ruleFields, hideFields }, or null when it sees nothing
   * permissions: the ones of the role (config.roles.permissions.json)
   */
  getRole: (permissions, serviceName) => {
    const { show, hideFields = [] } = permissions?.[serviceName] || {};

    // everything
    // example: the professors, for the role professor
    if (show === 'all') {
      return { permissions, showsAll: true, ruleFields: [], hideFields };
    }

    // nothing: show is 'none', or the list is not written in the permissions of the role
    // example: the groups, for the role portal-admin
    if (!show || typeof show !== 'object') {
      return null;
    }

    // the objects of the rule; a field or a word that does not exist shows nothing
    // example: the groups, for the role student
    //   the ruleFields are [{ serviceName: 'groups', userField: 'students.id', referenceFields: [] }]
    const ruleFields = [];
    for (const [name, word] of Object.entries(show)) {
      const ruleField = Rules.getRuleField(serviceName, name);
      if (ruleField && RuleWords.has(word)) {
        ruleFields.push(ruleField);
      }
    }

    // the rule shows only the current user, and nothing is hidden from itself
    // example: the students, for the role student: the rule is { "id": "is-current-user" }
    const isOnlyItself = Object.values(show).every((word) => word === 'is-current-user');
    return { permissions, showsAll: false, ruleFields, hideFields: isOnlyItself ? [] : hideFields };
  },

  /**
   * read the objects of the other services that the rules need: one read for each other service, for all the rules of
   * all the roles (no read when the rules need only this service)
   * returns { status, value: { <other service>: [ objects ] } } or { status, error }
   */
  getOtherObjects: async (serviceName, ruleFields, _ctx) => {
    // what is needed from each other service: the fields that can have the current user, and the fields to read
    // example: david (a professor) asks for the groups
    //   for the schedules: the userFields are 'professors.id', the fields are 'professors.id' and 'groups.id'
    // example: jane (a student) asks for the groups: nothing, the rule is about the groups
    const needs = new Map();
    for (const { serviceName: otherName, userField, referenceFields } of ruleFields) {
      if (otherName === serviceName) {
        continue;
      }
      if (!needs.has(otherName)) {
        needs.set(otherName, { userFields: new Set(), fields: new Set() });
      }
      const { userFields, fields } = needs.get(otherName);
      userFields.add(userField);
      [userField, ...referenceFields].forEach((field) => fields.add(field));
    }

    // the objects that have the current user in one of these fields
    // example: david asks for the groups: 'professors.id=string(david)&projection=professors.id,groups.id'
    //   and the answer is [{ professors: [{ id: 'david' }], groups: [{ id: 'A' }] }] (the schedule math)
    const otherObjects = {};
    for (const [otherName, { userFields, fields }] of needs) {
      const userNames = [...userFields].join(',');
      const projection = [...fields].join(',');
      const search = `${userNames}=string(${_ctx.userID})&projection=${projection}`;
      const r = await Services[otherName].rest.getAll(search, _ctx);
      if (r.error) {
        return r;
      }
      otherObjects[otherName] = r.value;
    }
    return { status: 200, value: otherObjects };
  },

  /**
   * the condition of a field of a rule: the objects of the service that have one of the ids in the field
   * otherObjects: the objects of the other services that were read (getOtherObjects)
   * returns { field, ids } (ids is a Set)
   */
  getCondition: (serviceName, ruleField, otherObjects, userID) => {
    // the current user is in the objects of this service
    // example: jane asks for the groups
    //   the field of the rule is { serviceName: 'groups', userField: 'students.id', referenceFields: [] }
    //   returns { field: 'students.id', ids: ['jane'] }
    if (ruleField.serviceName === serviceName) {
      return { field: ruleField.userField, ids: new Set([userID]) };
    }

    // the current user is in the objects of another service: the objects of this one are found by the ids it has
    // example: david asks for the groups
    //   the field of the rule is
    //   { serviceName: 'schedules', userField: 'professors.id', referenceFields: ['groups.id'] }
    //   the schedule math has david in 'professors.id', and the groups ['A'] in 'groups.id'
    //   returns { field: 'id', ids: ['A'] }
    const ids = new Set();
    for (const obj of otherObjects[ruleField.serviceName]) {
      // an object can be read for another field, so it is checked for this one
      const usersIDs = CommonUtils.getValues(obj, ruleField.userField);
      if (!usersIDs.includes(userID)) {
        continue;
      }
      for (const referenceField of ruleField.referenceFields) {
        const referencedIDs = CommonUtils.getValues(obj, referenceField);
        referencedIDs.forEach((id) => ids.add(id));
      }
    }
    return { field: 'id', ids };
  },

  /**
   * the filter of the list: the objects of at least one condition
   * example: the conditions are [{ field: 'students.id', ids: ['jane'] }, { field: 'id', ids: ['A'] }]
   *   returns { $or: [{ 'students.id': { $in: ['jane'] } }, { id: { $in: ['A'] } }] }
   */
  getFilter: (conditions) => {
    // no condition: nothing is seen
    if (!conditions.length) {
      return { id: { $in: [] } };
    }

    const filters = conditions.map(({ field, ids }) => ({ [field]: { $in: [...ids] } }));
    return { $or: filters };
  },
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
   * the fields of a list that a role does not see
   */
  getHiddenFields: ({ permissions, hideFields }, serviceName) => {
    // the hidden fields of the objects of the list
    // example: the students are { show: 'all', hideFields: ['user.email'] }: the field 'user.email'
    const hiddenFields = [...hideFields];

    // the hidden fields of the people inside the objects
    for (const place of Object.keys(Services[serviceName].people)) {
      const people = permissions[`${serviceName}.${place}`];
      if (people?.show === 'all') {
        // all the people are seen, without some of their fields
        // example: 'groups.students' is { show: 'all', hideFields: ['user.email'] }: the field 'students.user.email'
        const peopleFields = people.hideFields.map((field) => `${place}.${field}`);
        hiddenFields.push(...peopleFields);
      } else {
        // not all the people are seen, so all their fields are hidden
        // example: 'groups.students' is { show: 'school-setting-classmates', ... }: the field 'students'
        hiddenFields.push(place);
      }
    }
    return hiddenFields;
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

/**
 * after the read: the hidden fields of the objects, and the people inside them
 */
const Answer = {
  /**
   * remove the hidden fields from the objects; the current user sees all the fields of itself
   * example: jane sees the students [jane, john], the hidden fields are ['user.email']
   *   jane keeps its email, john is { id: 'john', user: { name: 'John' } }
   */
  removeFields: (objs, hideFields, userID) => {
    for (const obj of objs) {
      if (obj.id !== userID) {
        hideFields.forEach((field) => CommonUtils.removeField(obj, field));
      }
    }
  },

  /**
   * the settings of the school, {} when they are not needed: they are read (once) only when a role sees people by a
   * setting, and the answer has people in that place
   * example: jane (a student) asks for the groups, 'groups.students' is shown by 'school-setting-classmates'
   *   returns { status: 200, value: { removedMembers: 'keep', classmates: 'show' } }
   * example: jane asks for the groups with only their names: no students in the answer, so {}
   * example: david (a professor) asks for the groups, 'groups.students' is 'all' for it, so {}
   */
  getSettings: async (objs, { serviceName, roles }, _ctx) => {
    for (const place of Object.keys(Services[serviceName].people)) {
      const people = roles.map(({ permissions }) => permissions[`${serviceName}.${place}`]);
      const isBySetting = people.some((permission) => SchoolSettings[permission?.show]);
      const hasPeople = objs.some((obj) => CommonUtils.getValues(obj, place).length);
      if (isBySetting && hasPeople) {
        return await SchoolsRest.getSettings(_ctx.tenantID, _ctx);
      }
    }
    return { status: 200, value: {} };
  },

  /**
   * if the people inside an object are shown by a permission
   * example: the permission is { show: 'school-setting-classmates', hideFields: ['user.email'] }
   *   the settings are { classmates: 'show' }: true
   *   the settings are { classmates: 'hide' }: false
   */
  showsPeople: (permission, settings) => {
    if (permission?.show === 'all') {
      return true;
    }

    const schoolSetting = SchoolSettings[permission?.show];
    return schoolSetting ? settings[schoolSetting.name] === schoolSetting.value : false;
  },

  /**
   * if an object of the list is shown by a role: the same conditions as the filter, checked on the object
   * example: the role student of jane has the conditions [{ field: 'students.id', ids: ['jane'] }]
   *   the group A has ['jane', 'john'] in 'students.id': true
   *   the group B has ['mary'] in 'students.id': false
   */
  isShownBy: (obj, { showsAll, conditions }) => {
    if (showsAll) {
      return true;
    }

    return conditions.some(({ field, ids }) => {
      const objIDs = CommonUtils.getValues(obj, field);
      return objIDs.some((id) => ids.has(id));
    });
  },

  /**
   * what the current user sees of the people in a place of an object: { isSeen, hideFields }
   */
  getPeopleView: (obj, place, { serviceName, roles }, settings) => {
    // the roles that show the object
    // example: jane is a student (in the group A), and also a professor (of a schedule with the group B)
    //   the group A is shown by its role student, the group B by its role professor
    const rolesOfObject = roles.filter((role) => Answer.isShownBy(obj, role));

    // which role shows the object is known only if the answer has the fields of the conditions
    // example: jane asks for the groups with only the names of their students: the answer does not have 'students.id'
    //   and 'id', so it is not known if a group is the one where it is a student, or the one that it teaches
    const isKnown = rolesOfObject.length > 0;
    const rolesToCheck = isKnown ? rolesOfObject : roles;

    // the permissions of these roles for the people, and the ones that show them
    // example: the students of the group A for a student, the setting classmates is 'show'
    //   permissions: [{ show: 'school-setting-classmates', hideFields: ['user.email'] }]
    //   shownBy: the same; [] when the setting is 'hide'
    const permissions = rolesToCheck.map((role) => role.permissions[`${serviceName}.${place}`]);
    const shownBy = permissions.filter((permission) => Answer.showsPeople(permission, settings));
    const hiddenBy = shownBy.map(({ hideFields }) => hideFields);

    // known: it sees what each of these roles sees, so one role that shows the people is enough, and a field is hidden
    // only when all of them hide it
    // example: jane is a student in the group A (hides ['user.email']) and also teaches it (hides [])
    //   returns { isSeen: true, hideFields: [] }
    if (isKnown) {
      return { isSeen: shownBy.length > 0, hideFields: CommonUtils.getCommonValues(hiddenBy) };
    }

    // not known: only what all the roles see, so all of them must show the people, and a field is hidden when one of
    // them hides it
    // example: a student (hides ['user.email']) that is also a professor (hides [])
    //   returns { isSeen: true, hideFields: ['user.email'] }
    const isShownByAll = shownBy.length > 0 && shownBy.length === permissions.length;
    return { isSeen: isShownByAll, hideFields: hiddenBy.flat() };
  },

  /**
   * remove from a place of an object the people that are not seen (the current user always sees itself), and the hidden
   * fields of the others
   * example: jane asks for the groups, the place 'students' of the group A has [jane, john]
   *   the setting classmates is 'show': [jane, john without its email]
   *   the setting classmates is 'hide': [jane]
   */
  hidePeople: (obj, place, scope, settings) => {
    const { isSeen, hideFields } = Answer.getPeopleView(obj, place, scope, settings);

    // the objects that have the list of people, and the name of the list
    // example: the place 'students' of a group: the list 'students' of the group
    // example: the place 'groups.students' of a schedule: the list 'students' of each group of the schedule
    const ownerNames = place.split('.');
    const listName = ownerNames.pop();
    const owners = ownerNames.length ? CommonUtils.getValues(obj, ownerNames.join('.')) : [obj];

    for (const owner of owners) {
      // the list was not asked (the projection)
      if (!owner[listName]) {
        continue;
      }

      if (!isSeen) {
        owner[listName] = owner[listName].filter((person) => person.id === scope.userID);
      }
      Answer.removeFields(owner[listName], hideFields, scope.userID);
    }
  },
};

const Public = {
  /**
   * restrict a list to what the caller sees: its filter (any of its roles; none: nothing); a search or a sort by what
   * it does not see is refused (400)
   * filter: { filter, projection, limit, skip, sort } (RestApiUtils.buildFilterFromReq), changed
   * serviceName: the service of the list
   * returns { status, value: scope } or { status, error }; scope: what the caller sees, for hide; null: everything
   */
  restrict: async (filter, serviceName, _ctx) => {
    // everything is seen: a call of another service (it has no roles), or a role that sees everything
    // example: the roles are ['student', 'admin']
    if (!_ctx.roles || _ctx.roles.some((role) => Permissions[role] === 'all')) {
      return { status: 200, value: null };
    }

    // 1. what each role sees of the list, without the roles that see nothing of it
    // example: jane (the roles are ['student']) asks for the groups
    //   the role is { permissions, showsAll: false, ruleFields, hideFields: [] }
    //   its ruleFields are [{ serviceName: 'groups', userField: 'students.id', referenceFields: [] }]
    const allRoles = _ctx.roles.map((role) => Rules.getRole(Permissions[role], serviceName));
    let roles = allRoles.filter((role) => role);

    // 2. the search and the sort have no field that one of the roles does not see
    // example: jane asks for the groups, the hidden fields are ['students']
    //   GET /groups?name=A is allowed, GET /groups?students.user.name=John is refused
    const hiddenFields = roles.flatMap((role) => Search.getHiddenFields(role, serviceName));
    const fields = Search.getFields(filter);
    const refusedField = fields.find((field) => Search.isHidden(field, hiddenFields));
    if (refusedField) {
      const msg = `The list can not be searched or sorted by "${refusedField}"`;
      return { status: 400, error: { message: msg, error: new Error(msg) } };
    }

    // 3. a role that sees the whole list makes the others not needed (so nothing is read for them), except when the
    // objects have people inside: each role can see other people of them
    // example: a student that is also a professor asks for the professors: only the role professor is kept, it sees all
    const rolesThatSeeAll = roles.filter((role) => role.showsAll);
    const places = Object.keys(Services[serviceName].people);
    if (rolesThatSeeAll.length && !places.length) {
      roles = rolesThatSeeAll;
    }

    // 4. the conditions of each role, with one read of the schedules for all of them (or none)
    // example: jane asks for the groups: [{ field: 'students.id', ids: ['jane'] }], no read
    // example: david asks for the groups: [{ field: 'id', ids: ['A'] }], the schedules of david are read
    const ruleFields = roles.flatMap((role) => role.ruleFields);
    const rOther = await Rules.getOtherObjects(serviceName, ruleFields, _ctx);
    if (rOther.error) {
      return rOther;
    }
    for (const role of roles) {
      role.conditions = role.ruleFields.map((ruleField) =>
        Rules.getCondition(serviceName, ruleField, rOther.value, _ctx.userID)
      );
    }

    // 5. the filter of the request, and the one of the conditions
    // example: jane asks for GET /groups?name=A
    //   { $and: [{ name: 'A' }, { $or: [{ 'students.id': { $in: ['jane'] } }] }] }
    if (!rolesThatSeeAll.length) {
      const conditions = roles.flatMap((role) => role.conditions);
      const rolesFilter = Rules.getFilter(conditions);
      filter.filter = { $and: [filter.filter, rolesFilter] };
    }
    return { status: 200, value: { userID: _ctx.userID, serviceName, roles } };
  },

  /**
   * hide from the answer of a list (or of the details) what the caller does not see: the hidden fields of its objects,
   * and the people inside them; the objects are changed
   * scope: what the caller sees (restrict)
   * returns { status, value: objs } or { status, error }
   */
  hide: async (objs, scope, _ctx) => {
    // everything is seen
    if (!scope) {
      return { status: 200, value: objs };
    }

    // 1. the hidden fields of the objects of the list
    // example: a role that sees all the students without their emails: the hidden fields are ['user.email']
    const hideFields = scope.roles.flatMap((role) => role.hideFields);
    Answer.removeFields(objs, hideFields, scope.userID);

    // 2. the settings of the school that show people
    // example: { removedMembers: 'keep', classmates: 'show' }
    const rSettings = await Answer.getSettings(objs, scope, _ctx);
    if (rSettings.error) {
      return rSettings;
    }

    // 3. the people inside the objects
    // example: jane asks for the groups: the students of the group A are [jane, john without its email]
    const places = Object.keys(Services[scope.serviceName].people);
    for (const obj of objs) {
      for (const place of places) {
        Answer.hidePeople(obj, place, scope, rSettings.value);
      }
    }
    return { status: 200, value: objs };
  },

  /**
   * the schools of a user, each with the fields that all its roles in it hide, so a client does not show their columns
   * example: the schools are [{ id: 'school1', roles: ['student'] }]
   *   returns [{ id: 'school1', roles: ['student'], hideFields: { 'groups.students': ['user.email'], ... } }]
   */
  addHideFields: (schools) => {
    return (schools || []).map((school) => {
      // the permissions of its roles; a role that sees everything: nothing is hidden
      // example: the roles ['student', 'portal-admin']: [permissions of student, 'none'], so only the ones of student
      const allRoles = (school.roles || []).map((role) => Permissions[role]);
      const roles = allRoles.includes('all') ? [] : allRoles.filter((permissions) => typeof permissions === 'object');

      const hideFields = {};
      const names = roles.flatMap((permissions) => Object.keys(permissions)); // 'students', 'groups.students', ...
      for (const name of names) {
        // what each role that shows something hides, and what all of them hide
        // example: 'groups.students' for the roles ['student', 'professor']: [['user.email'], []], so nothing
        const permissions = roles.map((role) => role[name]);
        const shownBy = permissions.filter((permission) => permission && permission.show !== 'none');
        const hiddenBy = shownBy.map((permission) => permission.hideFields || []);
        const fields = CommonUtils.getCommonValues(hiddenBy);
        if (fields.length) {
          hideFields[name] = fields;
        }
      }
      return { ...school, hideFields };
    });
  },
};

module.exports = { ...Public, Services, SchoolSettings };
