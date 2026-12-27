/**
 * Users service
 */

const Joi = require('joi');

const BaseServiceUtils = require('../../core/utils/base-service.utils.js');
const DatabaseManagerUtils = require('../../core/utils/database-manager.utils.js');
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const RestApiUtils = require('../../core/utils/rest-api.utils');
const TranslationsUtils = require('../../core/utils/translations.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const ConfigSettings = require('../config.settings.js');
const ValidationUtils = require('../../core/utils/validation.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const CacheService = require('../cache/cache.service.js');
const UsersRest = require('../rest/users.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const EventsRest = require('../rest/events.rest.js');
const UsersConstants = require('./users.constants.js');
const WebServerConstants = require('../../web-server/web-server.constants.js');
const UsersDatabase = require('./users.database.js');
const UsersAgreementsService = require('./users.agreements.service.js');

/**
 * validation
 */
const SchemaSchools = Joi.array().items(
  Joi.object().keys({
    id: Joi.string().min(1).max(64).required(),
    roles: Joi.array()
      .items(
        Joi.string()
          .min(1)
          .max(32)
          .required()
          .valid(...Object.values(UsersConstants.Roles))
      )
      .min(1)
      .required(),
  })
);

const Schema = {
  // the profile fields that the user (and the admins of the school) can change
  UserProfile: Joi.object().keys({
    name: Joi.string().trim().min(1).max(128), // without the spaces around it (only spaces: refused)
    // an empty value clears the field, e.g. { birthday: '', phoneNumber: '', address: '' }
    birthday: Joi.string().isoDate().allow(''), // kept as an iso string (a date would be converted to a Date object)
    phoneNumber: Joi.string()
      .allow('')
      .max(32)
      .regex(/^[0-9+\-. ]*$/), // 0-9 + - . and spaces, e.g. '+40 721-123.456'
    address: Joi.string().allow('').max(256),
    language: Joi.string().valid(...WebServerConstants.Languages), // the language of the UI (and of its emails)
  }),

  // what a portal admin can change of another user (the other profile fields are personal, the email is the login)
  UserName: Joi.object().keys({
    name: Joi.string().trim().min(1).max(128), // without the spaces around it (only spaces: refused)
  }),

  // pending is only the initial state (set on create): a status never goes back to pending
  UserStatus: Joi.object().keys({
    status: Joi.string().min(1).max(64).valid(UsersConstants.Status.Active, UsersConstants.Status.Disabled).required(),
  }),

  UserEmail: Joi.object().keys({
    email: ValidationUtils.email(),
  }),
};

const Validators = {
  Get: {
    filter: ['id', 'email', 'status', 'name', 'phoneNumber', 'address', 'schools.id', 'schools.name'], // some have index
    sort: { name: 1 },
  },

  // the lists of a portal admin: no filter on the schools of the users
  GetPortal: {
    filter: ['id', 'email', 'status', 'name'],
    sort: { name: 1 },
  },

  Post: Schema.UserEmail.keys({
    id: Joi.string().min(1).max(64), // (internal) a new id given by the invite (the traces are linked to it first)
    name: Joi.string().trim().min(1).max(128), // without the spaces around it (only spaces: refused)
    type: Joi.string().valid(UsersConstants.Type),
    language: Joi.string().valid(...WebServerConstants.Languages), // the language of its invitation
    schools: SchemaSchools,
  }).fork(['email', 'schools'], (x) => x.required() /*make required */),

  // profile fields only: the status is global (all the schools of the user) and has its own route (portal admin)
  Put: Schema.UserProfile.min(1), // a change has at least one field
  PutPortal: Schema.UserName.min(1),
  PutStatus: Schema.UserStatus,
  PutEmail: Schema.UserEmail.fork(['email'], (x) => x.required() /*make required */),

  Patch: Joi.object()
    .keys({
      // for patch allowed operations are set, unset
      set: Schema.UserProfile,
      unset: Joi.array().items(Joi.string().min(1).max(128).valid('phoneNumber')),
    })
    .min(1), // a change has at least one operation
  PatchPortal: Joi.object()
    .keys({
      set: Schema.UserName,
    })
    .min(1),
  PatchStatus: Joi.object().keys({
    set: Schema.UserStatus.required(),
  }),

  PatchSchool: Joi.object().keys({
    // for patch school allowed operations are add, remove
    add: Joi.object().keys({
      schools: SchemaSchools,
    }),
    remove: Joi.object().keys({
      schools: SchemaSchools,
    }),
  }),

  // the agreements that the user read and accepts (postAgreements): the version of each one, all are required, each in
  // its current version (a document changed after it was read is refused)
  PostAgreements: Joi.object()
    .keys(
      Object.fromEntries(
        Object.entries(UsersConstants.Agreements).map(([name, agreement]) => [
          name,
          Joi.number()
            .integer()
            .valid(agreement.version)
            .required()
            .messages({ 'any.only': 'The documents were changed, read them again' }),
        ])
      )
    )
    .required(),

  // the agreements kept on the user (only postAgreements writes them, never the profile): each one with its version,
  // its date and when it was accepted
  Agreements: Joi.object().keys({
    agreements: Joi.object()
      .keys(
        Object.fromEntries(
          Object.keys(UsersConstants.Agreements).map((name) => [
            name,
            Joi.object()
              .keys({
                version: Joi.number().integer().min(1).required(),
                date: Joi.string()
                  .pattern(/^\d{4}-\d{2}-\d{2}$/)
                  .required(), // the effective date (a day)
                acceptedAt: Joi.string().isoDate().required(),
              })
              .required(),
          ])
        )
      )
      .required(),
  }),

  // the internal changes of the status (never from a request)
  Activate: Joi.object().keys({
    status: Joi.string().valid(UsersConstants.Status.Active).required(),
  }),
};

const Private = {
  Action: {
    ...BaseServiceUtils.Constants.Action,
    PutEmail: 'putEmail',
    PostAgreements: 'postAgreements',
    PutStatus: 'putStatus',
    PatchStatus: 'patchStatus',
    PatchSchool: 'patchSchool',
    Activate: 'activate',
  },

  /**
   * the timer of the cleanup of the pending users (see Public.deleteExpiredPending), and the most users removed at once
   */
  PendingCleanupTimer: null,
  PendingCleanupBatch: 100,

  /**
   * start the regular cleanup of the users whose invitation was not used in time (every pod runs it: a user removed
   * by another pod is not found, which is fine); the timer does not keep the process alive
   */
  startPendingCleanup: () => {
    // an init again (the tests) starts it again
    clearInterval(Private.PendingCleanupTimer);

    // every hour, or as often as the expiry when it is shorter (SMALL_API_PENDING_EXPIRES_IN): a pending record is
    // removed at most one interval after it expired
    const expiresIn = ConfigSettings.getPendingExpiresIn();
    const interval = Math.min(UsersConstants.PendingCleanupInterval, expiresIn) * 1000;
    console.log(
      `\n${
        UsersConstants.ServiceName
      }: the pending users expire ${expiresIn} s after they were created, checked every ${interval / 1000} s`
    );
    Private.PendingCleanupTimer = setInterval(async () => {
      // the events of the cleanup are written in the log of the portal school
      const cleanupUser = EventsRest.Constants.NoLoginUsers.PendingCleanup;
      const _ctx = {
        reqID: 'UsersPendingCleanup',
        lang: 'en',
        tenantID: process.env.SMALL_API_PORTAL_SCHOOL_ID,
        userID: cleanupUser,
        username: cleanupUser,
      };
      try {
        const r = await Public.deleteExpiredPending(_ctx);
        if (r.error) {
          console.log(`\n${UsersConstants.ServiceName}: the cleanup of the pending users failed: ${r.error.message}`);
        }
      } catch (e) {
        console.log(
          `\n${UsersConstants.ServiceName}: the cleanup of the pending users failed: ${CommonUtils.getLogError(e)}`
        );
      }
    }, interval);
    Private.PendingCleanupTimer.unref();
  },

  /**
   * the user as it is now (a conditional change that did not apply: the status was changed meanwhile)
   * returns { status, value } with the default projection, or { status, error }
   */
  getCurrentStatus: async (objID, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    // after a conditional write that changed nothing (no object in its answer): read on the primary
    const rget = await DbOpsUtils.getOne(config, objID, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    return BaseServiceUtils.getProjectedResponse(rget, null /*default projection */, _ctx);
  },

  Notification: NotificationsUtils.Constants.Notification,

  /**
   * who the caller is for the user that a request targets (/users/:id)
   */
  Access: {
    Self: 'self', // the user itself: all its data
    Portal: 'portal', // a portal admin (on the portal school): any user, without its schools, only the name is changed
    Member: 'member', // an admin of the current school: a member of the school, only the current school is shown
  },

  /**
   * what a portal admin sees of a user (not its schools and not its personal profile fields)
   */
  PortalProjection: {
    _id: 0,
    id: 1,
    name: 1,
    email: 1,
    type: 1,
    status: 1,
    createdTimestamp: 1,
    lastModifiedTimestamp: 1,
    modifiedCount: 1,
    _lang_en: 1,
  },

  /**
   * the portal school is the tenant of the request (only portal admins can select it)
   */
  isPortalTenant: (_ctx) => {
    const portalSchoolID = process.env.SMALL_API_PORTAL_SCHOOL_ID;
    return !!portalSchoolID && _ctx.tenantID === portalSchoolID;
  },

  /**
   * error for the routes of the portal admins called on another school
   */
  portalRequired: () => {
    const msg = 'Portal school access required';
    return { status: 403, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * get all for a request with a schema of the allowed filters and an optional restriction set by the caller
   * req: { query }
   * restrictFilter: (filter) => {} the restriction of the caller, optional
   * options: { readPreference? } the options of the read (an internal request: the ones asked by the calling service),
   *   optional
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllForReq: async (req, schema, _ctx, restrictFilter, options) => {
    // convert query to mongo build filter: { filter, projection, limit, skip, sort }
    const rf = await RestApiUtils.buildFilterFromReq(req, schema, _ctx);
    if (rf.error) {
      return rf;
    }
    const filter = rf.value;

    // optional restriction applied by the caller (like the portal admins list)
    restrictFilter?.(filter);

    // get all (and expanded too)
    let r = await Public.getAll(filter, _ctx, options);
    if (r.error) {
      return r;
    }

    // get corresponding count
    let rCount = await Public.getAllCount(filter, _ctx, options);
    if (rCount.error) {
      return rCount;
    }

    // success
    const metaInfo = RestApiUtils.getMetaInfo(filter, rCount.value, _ctx);
    return {
      status: metaInfo.status,
      value: {
        data: r.value,
        meta: metaInfo.meta,
      },
    };
  },

  /**
   * config
   * returns { serviceName, collection, maxTimeMS, schema, references, fillReferences, events }
   */
  getConfig: async (_ctx) => {
    const config = {
      serviceName: UsersConstants.ServiceName,
      collection: await UsersDatabase.collection(_ctx),
      maxTimeMS: DatabaseManagerUtils.getMaxTimeMS(), // the time limit of each database call (DbOpsUtils)
      references: [
        {
          fieldName: 'schools[]',
          service: SchoolsRest,
          projection: { id: 1, name: 1, type: 1, status: 1, createdTimestamp: 1, modifiedCount: 1 }, // the createdTimestamp and modifiedCount of the referenced school
        },
      ],
      notifications: {
        projection: {
          id: 1,
          name: 1,
          type: 1,
          status: 1,
          email: 1,
          schools: 1,
          createdTimestamp: 1,
          modifiedCount: 1,
        } /* for sync+async */,
      },
    };
    return config;
  },

  /**
   * the access of the caller to the user of a request (/users/:id)
   * the user itself, a portal admin (any user), or an admin of the current school (a member of the school; the route
   * roles allow /users/:id only to admins, and to the user itself)
   * the others: 403 (an existing user that is not a member of the current school) or 404 (no such user)
   * returns { status, value: Access } or { status, error }
   */
  getAccess: async (config, objID, _ctx) => {
    if (objID === _ctx.userID) {
      return { status: 200, value: Private.Access.Self };
    }
    if (Private.isPortalTenant(_ctx)) {
      return { status: 200, value: Private.Access.Portal };
    }

    // the real result: 404 the user does not exist, 403 it exists but it is not a member of the current school
    // (the controllers answer 404 to both, so the existence of a user is not disclosed)
    const notMember = () => {
      const msg = `The user ${objID} is not a member of the current school`;
      return { status: 403, error: { message: msg, error: new Error(msg) } };
    };
    if (!_ctx.tenantID) {
      return notMember();
    }

    const r = await CacheService.getOne(config, objID, { id: 1, schools: 1 }, _ctx);
    if (r.error) {
      return r;
    }
    if (!r.value.schools?.some((school) => school.id === _ctx.tenantID)) {
      return notMember();
    }

    return { status: 200, value: Private.Access.Member };
  },

  /**
   * the projection to read a user for an access: a portal admin reads only the fields of the portal projection
   */
  getProjectionForAccess: (projection, access) => {
    if (access !== Private.Access.Portal) {
      return projection;
    }

    const fields = Object.keys(projection || {}).filter(
      (field) => projection[field] && Private.PortalProjection[field]
    );
    if (!fields.length) {
      return Private.PortalProjection;
    }
    const entries = fields.map((field) => [field, 1]);
    return { _id: 0, ...Object.fromEntries(entries) };
  },

  /**
   * the response for an access: the schools of another user are not shown (a member: only the current school)
   */
  getResponseForAccess: (r, access, _ctx) => {
    if (r.error || access === Private.Access.Self || !Array.isArray(r.value?.schools)) {
      return r;
    }

    const schools =
      access === Private.Access.Member ? r.value.schools.filter((s) => s.id === _ctx.tenantID) : undefined;
    const value = { ...r.value, schools };
    if (!schools) {
      delete value.schools;
    }
    return { ...r, value };
  },

  /**
   * the roles a patch removed from a user: they are notified as removed, and the service of each role (admins,
   * professors, students) keeps its record of the user as a trace or deletes it (the setting of the school)
   * the examples of the two steps are about jane, a member of the schools A and B
   * userBefore: jane read before the patch (a separate read)
   * userAfter: jane after the patch (the answer of its write)
   * rolesRemovedByPatch: the roles the patch asked to remove (patchInfo.remove.schools)
   * returns userAfter with only the removed roles as its schools (with the other fields of the memberships):
   *   { ...userAfter, schools: [{ id: 'A', roles: ['professor'] }, { id: 'B', roles: ['admin'] }] }
   */
  getSchoolsDiff: (userBefore, userAfter, rolesRemovedByPatch = []) => {
    // the roles of jane after the patch, by school: { A: Set ['student'] } (no B: the membership was removed)
    const rolesAfter = new Map(userAfter.schools.map((school) => [school.id, new Set(school.roles)]));

    // step 1: the roles jane had before the patch and does not have after it
    const removedSchools = Private.getRemovedRoles(userBefore.schools, rolesAfter);

    // step 2: the roles the patch removed that the read before it did not see
    const schools = Private.addRolesRemovedByPatch(removedSchools, rolesRemovedByPatch, rolesAfter);
    return { ...userAfter, schools };
  },

  /**
   * step 1 of getSchoolsDiff: the roles of the memberships before the patch that are not there after it (a membership
   * is removed with its last role)
   * example: an admin removes the professor role of jane in A and her admin role in B (her only role in B)
   *   schoolsBefore: [{ id: 'A', roles: ['student', 'professor'] }, { id: 'B', roles: ['admin'] }]
   *   rolesAfter: { A: Set ['student'] }
   *   returns [{ id: 'A', roles: ['professor'] }, { id: 'B', roles: ['admin'] }]
   */
  getRemovedRoles: (schoolsBefore, rolesAfter) => {
    const removedSchools = [];
    for (const school of schoolsBefore) {
      // A: ['professor'] (A after has only 'student'); B: ['admin'] (no membership of B after: all its roles)
      const removedRoles = school.roles.filter((role) => !rolesAfter.get(school.id)?.has(role));
      if (removedRoles.length) {
        removedSchools.push({ ...school, roles: removedRoles });
      }
    }
    return removedSchools;
  },

  /**
   * step 2 of getSchoolsDiff: the roles the patch asked to remove that the user does not have after it, added to the
   * roles of step 1 when they are not there yet
   * why: the user before is read before the patch, by a separate call, so a role that another request gives between
   * the read and the patch is not in it; step 1 does not see that the patch removed that role, and nothing would tell
   * the service of the role:
   *   1. jane is a student of A; an admin removes her professor role in A, and the patch reads jane: A ['student']
   *   2. meanwhile an invite makes jane a professor of A: A ['student', 'professor'], and the professors service adds
   *      her professor record in A
   *   3. the patch removes the professor role: jane after is A ['student']
   *   4. step 1 compares A ['student'] with A ['student']: no role removed; the professors service is not notified,
   *      and jane stays an active professor of A in its lists, its groups and its schedules, without the role
   *   5. step 2: the patch removed A ['professor'] and jane after does not have it: A ['professor'] is notified as
   *      removed, and the professors service keeps her record as a trace or deletes it
   * a role given again by another request after the patch is in jane after: it is not added (she has it)
   * a role removed by another request too is notified twice: its service removes it once, the second time it finds
   * nothing to do
   * example (the steps above):
   *   removedSchools: [] (step 1)
   *   rolesRemovedByPatch: [{ id: 'A', roles: ['professor'] }]
   *   rolesAfter: { A: Set ['student'] }
   *   returns [{ id: 'A', roles: ['professor'] }]
   */
  addRolesRemovedByPatch: (removedSchools, rolesRemovedByPatch, rolesAfter) => {
    // the removed roles by school, those of step 1 first: {} (none in the example)
    const schools = new Map(removedSchools.map((school) => [school.id, school]));

    for (const patchSchool of rolesRemovedByPatch) {
      // the roles the patch removed that jane does not have after it: A ['professor']
      const removedRoles = patchSchool.roles.filter((role) => !rolesAfter.get(patchSchool.id)?.has(role));
      if (!removedRoles.length) {
        continue;
      }

      // added to the roles that step 1 found in the same school, once: A [] + ['professor'] -> A ['professor']
      const school = schools.get(patchSchool.id) ?? { id: patchSchool.id, roles: [] };
      const roles = [...new Set([...school.roles, ...removedRoles])];
      schools.set(patchSchool.id, { ...school, roles });
    }
    return [...schools.values()];
  },

  /**
   * update the referenced schools of the memberships a request wrote (a new user, the memberships a patch adds): the
   * schools are read again after the write; a school changed between its read (populateReferences) and the write,
   * like a school the portal admin disabled, was notified before the membership existed, so its change is applied now
   * (as its notification would be: only where the referenced school is older); a school deleted in between is removed
   * an invite or a change of roles reads its schools once more; the other requests do not
   * memberships: the memberships as written [{ id, name, status, createdTimestamp, modifiedCount, roles }]
   * returns { status, value: [ids of the users changed] } or the failure
   */
  updateReferencedSchools: async (memberships, _ctx) => {
    if (!memberships?.length) {
      return { status: 200, value: [] };
    }
    const config = await Private.getConfig(_ctx);
    const [schoolsRef] = config.references; // the referenced schools (schools[])

    // the schools now, on the primary: { A: { id: 'A', status: 'disabled', modifiedCount: 4, ... } }
    const ids = memberships.map((school) => school.id);
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const rSchools = await SchoolsRest.getAllByIDs(ids, { ...schoolsRef.projection, _id: 0 }, _ctx, options);
    if (rSchools.error) {
      console.log(
        `\n${UsersConstants.ServiceName}: failed to read again the schools ${ids}: ${rSchools.error.message}`
      );
      return rSchools;
    }
    const schoolsNow = Object.fromEntries(rSchools.value.map((school) => [school.id, school]));

    // changed since they were read: a larger modifiedCount, or created again (another createdTimestamp); or deleted
    const isChanged = (school) => {
      const now = schoolsNow[school.id];
      return now.modifiedCount > school.modifiedCount || now.createdTimestamp !== school.createdTimestamp;
    };
    const modified = memberships.filter((school) => schoolsNow[school.id] && isChanged(school));
    const removed = memberships.filter((school) => !schoolsNow[school.id]);
    if (!modified.length && !removed.length) {
      return { status: 200, value: [] };
    }

    // applied as the notification of the schools: the modified ones as they are now, the removed ones
    console.log(`\n${UsersConstants.ServiceName}: schools changed while their memberships were written: ${ids}`);
    const notification = {
      serviceName: SchoolsRest.Constants.ServiceName,
      [Private.Notification.Modified]: modified.map((school) => schoolsNow[school.id]),
      [Private.Notification.Removed]: removed,
    };
    return await Private.onSchoolsNotification(notification, _ctx);
  },

  /**
   * remove the users invited only to a school that was deleted, that never logged in (pending): as when an invitation
   * is not used in time (deleteExpiredPending), the user, its login and its links are removed; a user of another school
   * too, or one that logged in, keeps its account (it loses only the membership)
   * example: school B deleted; jane pending only in B -> removed; john pending in A and B -> kept (he loses B)
   * a failure is logged and the next users are still removed; the first failure is returned at the end
   * returns { status, value: [ removed ids ] } or { status, error }
   */
  deletePendingOfSchool: async (config, schoolID, _ctx) => {
    const filter = {
      filter: { status: UsersConstants.Status.Pending, 'schools.id': schoolID, schools: { $size: 1 } },
      projection: { _id: 0, id: 1 },
    };
    // read on the primary: a user that logged in just before is still pending on a secondary, it would be removed
    const rUsers = await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
    if (rUsers.error) {
      console.log(
        `\n${UsersConstants.ServiceName}: failed to read the pending users of ${schoolID}: ${rUsers.error.message}`
      );
      return rUsers;
    }

    const removedIDs = [];
    let failure = null; // the first failure (the next users are still removed)
    for (const user of rUsers.value) {
      console.log(`\n${UsersConstants.ServiceName}: ${user.id} was invited only to the deleted school: it is removed`);
      const r = await Public.delete(user.id, _ctx);
      if (r.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to remove the pending user ${user.id}: ${r.error.message}`
        );
        failure ??= r;
        continue;
      }
      removedIDs.push(user.id);
    }
    return failure || { status: 200, value: removedIDs };
  },

  /**
   * schools notification: the schools referenced by the users (schools[])
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the school was deleted): the users invited only to it that never logged in (pending) are removed, as
   *   when their invitation is not used in time; the memberships of the school are removed from the other users
   * (a membership is added by an invite or a role, not by a notification)
   * nothing is notified (the memberships are not referenced by other services)
   * a failure is logged and the next schools are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onSchoolsNotification: async (notification, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const [schoolsRef] = config.references; // the referenced schools (schools[]): the only references of the users
    const changedUsersIDs = new Set();
    let failure = null; // the first failure (the next schools are still done)

    // the modified schools, where they are referenced
    for (const school of notification[Private.Notification.Modified] || []) {
      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, schoolsRef, referencedSchool, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to update the referenced school ${school.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedUsersIDs.add(id));
    }

    // the deleted schools
    for (const school of notification[Private.Notification.Removed] || []) {
      // the users invited only to this school, that never logged in: removed with their login and their links
      const rPending = await Private.deletePendingOfSchool(config, school.id, _ctx);
      if (rPending.error) {
        failure ??= rPending;
      }

      console.log(`\n${UsersConstants.ServiceName}: remove the deleted school ${school.id} from the users`);

      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(config, schoolsRef, referencedSchool, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to remove the school ${school.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: [...changedUsersIDs] };
  },
};

const Public = {
  /**
   * init
   */
  init: async () => {
    // the users whose invitation was not used in time are removed regularly
    Private.startPendingCleanup();

    // the documents of the agreements
    await UsersAgreementsService.init();
  },

  /**
   * get all users for a request: only portal admins (on the portal school), for the users page
   * the schools of the users are not shown and can not be filtered
   * req: { query }
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllForReq: async (req, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    return await Private.getAllForReq(req, Validators.GetPortal, _ctx, (filter) => {
      filter.projection = Private.getProjectionForAccess(filter.projection, Private.Access.Portal);
    });
  },

  /**
   * get all for an internal request (called from signup / invite by email)
   * req: { query }
   * options: { readPreference? } the options of the read asked by the calling service (in its token)
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getAllInternalForReq: async (req, _ctx, options) => {
    return await Private.getAllForReq(req, Validators.Get, _ctx, null, options);
  },

  /**
   * get all the users that have a role on a school, only for the portal school tenant (portal admins)
   * returns only what a members list needs, other memberships of the users are not exposed
   * req: { query }
   * returns: { status, value: {data, meta} } or { status, error }
   */
  getSchoolMembersForReq: async (schoolID, role, req, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    return await Private.getAllForReq(req, Validators.GetPortal, _ctx, (filter) => {
      filter.filter = {
        $and: [filter.filter || {}, { schools: { $elemMatch: { id: schoolID, roles: role } } }],
      };

      // other memberships of these users are not part of the list
      filter.projection = { _id: 0, id: 1, name: 1, email: 1, status: 1, _lang_en: 1 };
    });
  },

  /**
   * get all portal admins (users with the portal-admin role on the portal school)
   * called only by portal admins (route role)
   */
  getPortalAdminsForReq: async (req, _ctx) => {
    return await Public.getSchoolMembersForReq(
      process.env.SMALL_API_PORTAL_SCHOOL_ID,
      UsersConstants.Roles.PortalAdmin,
      req,
      _ctx
    );
  },

  /**
   * get all admins of a school
   * called only by portal admins (route role)
   */
  getSchoolAdminsForReq: async (schoolID, req, _ctx) => {
    return await Public.getSchoolMembersForReq(schoolID, UsersConstants.Roles.Admin, req, _ctx);
  },

  /**
   * delete a school admin: removes the admin role of the user on that school (the user and its other roles are kept)
   * called only by portal admins (route role, on the portal school); all the admins of a school can be removed,
   * a portal admin can invite a new one when needed
   * returns { status, value } or { status, error }
   */
  deleteSchoolAdmin: async (schoolID, objID, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    const config = await Private.getConfig(_ctx);
    const adminRole = UsersConstants.Roles.Admin;

    // the user must be an admin of the school (read on the primary: an admin given by the request before is found)
    const rUser = await DbOpsUtils.getOne(config, objID, { id: 1, schools: 1 }, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rUser.error) {
      return rUser;
    }
    if (!rUser.value.schools?.some((school) => school.id === schoolID && school.roles?.includes(adminRole))) {
      const msg = `Not found ${objID}`;
      return { status: 404, error: { message: msg, error: new Error(msg) } };
    }

    // remove only the admin role on that school
    const patchInfo = { remove: { schools: [{ id: schoolID, roles: [adminRole] }] } };
    const r = await Public.patchInternal(objID, patchInfo, Validators.PatchSchool, Private.Action.PatchSchool, _ctx);
    return Private.getResponseForAccess(r, Private.Access.Portal, _ctx);
  },

  /**
   * get all
   * filter: { filter?, projection?, limit?, skip?, sort? }
   * options: { readPreference? } the options of the read (DbOpsUtils.getAll; the user of a login, of an invite: the
   *   primary, { readPreference: DbOpsUtils.Constants.ReadPrimary })
   * returns { status, value } or { status, error }
   */
  getAll: async (filter, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAll(config, filter, _ctx, options);
  },

  /**
   * get all count
   * filter: { filter? }
   * options: { readPreference? } the options of the read (DbOpsUtils.getAllCount)
   * returns { status, value } or { status, error }
   */
  getAllCount: async (filter, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await DbOpsUtils.getAllCount(config, filter, _ctx, options);
  },

  /**
   * get all by ids: the objects referenced by another service before it writes them (populateReferences) or a read that
   * decides a write (the roles of a user)
   * options: { readPreference? } the options of the read, built by the caller (populateReferences and the roles of a
   *   user ask the primary, { readPreference: DbOpsUtils.Constants.ReadPrimary }: an object written just before, by
   *   an earlier request or by another service, is found)
   * returns { status, value } or { status, error }
   */
  getAllByIDs: async (ids, projection, _ctx, options) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    return await CacheService.getAllByIDs(config, ids, projection, _ctx, options);
  },

  /**
   * get one for a request: the user itself, any user for a portal admin, or a member of the current school
   * returns { status, value } or { status, error }
   */
  getOne: async (objID, projection, _ctx) => {
    const config = await Private.getConfig(_ctx); // { serviceName, collection }
    const rAccess = await Private.getAccess(config, objID, _ctx);
    if (rAccess.error) {
      return rAccess;
    }
    const access = rAccess.value;

    const accessProjection = Private.getProjectionForAccess(projection, access);
    const r = await CacheService.getOne(config, objID, accessProjection, _ctx);
    return Private.getResponseForAccess(r, access, _ctx);
  },

  /**
   * post
   */
  post: async (objInfo, _ctx) => {
    objInfo.type = UsersConstants.Type;
    objInfo.name = objInfo.name || objInfo.email; // the default name is the email

    // validate
    const v = Validators.Post.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    objInfo.status = UsersConstants.Status.Pending; // add default status pending (removed when its invitation is not used in time)

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);
    objInfo = CommonUtils.patch2obj(objInfo);

    // post
    const r = await DbOpsUtils.post(config, objInfo, _ctx);
    if (r.error) {
      return r;
    }

    // the schools of its memberships, changed meanwhile (a school disabled): applied now
    await Private.updateReferencedSchools(objInfo.schools, _ctx);

    // raise event for post
    await EventsRest.raiseEventForObject(UsersConstants.ServiceName, Private.Action.Post, r.value, r.value, _ctx);

    // raise a notification for new obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await UsersRest.raiseNotification(Private.Notification.Added, [rnp.value], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, null /*default projection */, _ctx);
  },

  /**
   * delete
   */
  delete: async (objID, _ctx) => {
    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);

    // delete
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection
    const r = await DbOpsUtils.delete(config, objID, projection, _ctx);
    if (r.error) {
      return r;
    }

    // raise event for delete
    await EventsRest.raiseEventForObject(UsersConstants.ServiceName, Private.Action.Delete, r.value, r.value, _ctx);

    // raise a notification for removed obj: the user does not exist anymore, the users referenced by the schools as
    // traces are deleted (see the setting of each school)
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    const removedUser = { ...rnp.value, status: UsersConstants.Status.Deleted };
    let rn = await UsersRest.raiseNotification(Private.Notification.Removed, [removedUser], _ctx);

    // success
    return BaseServiceUtils.getProjectedResponse(r, null /*default projection */, _ctx);
  },

  /**
   * put
   * options: { filter? } a conditional update (see DbOpsUtils.put): 409 when the user does not match the filter
   */
  putInternal: async (objID, objInfo, validator, action, _ctx, options = null) => {
    // validation is done in caller functions
    const v = validator.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }
    objInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // if current user is trying to change the status to disabled, skip it for himself
    if (objID === _ctx.userID && objInfo.status === UsersConstants.Status.Disabled) {
      console.log(`\nSkipping disabling of current user ${objID}`);
      return {
        error: {
          message: 'Skipping disabling status of current user',
          error: new Error('Skipping disabling status of current user'),
        },
        status: 400,
      };
    }

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // no need to take diff before and after for users and trigger notification for deleted schools roles changes

    // populate references
    let rf = await ReferencesUtils.populateReferences({ ...config, fillReferences: true }, objInfo, _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(objInfo, _ctx);

    // put
    const r = await DbOpsUtils.put(config, objID, objInfo, projection, _ctx, options);
    if (r.error) {
      return r;
    }

    // raise event for put
    await EventsRest.raiseEventForObject(UsersConstants.ServiceName, action, r.value, objInfo, _ctx);

    // raise a notification for modified obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await UsersRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // since put will not change schools no need to take differences of schools and roles

    // success
    return BaseServiceUtils.getProjectedResponse(r, null /*default projection */, _ctx);
  },

  /**
   * put for a request: the user itself or a member of the current school (profile fields), or a portal admin (the name)
   */
  put: async (objID, objInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const rAccess = await Private.getAccess(config, objID, _ctx);
    if (rAccess.error) {
      return rAccess;
    }
    const access = rAccess.value;

    const validator = access === Private.Access.Portal ? Validators.PutPortal : Validators.Put;
    const r = await Public.putInternal(objID, objInfo, validator, Private.Action.Put, _ctx);
    return Private.getResponseForAccess(r, access, _ctx);
  },

  /**
   * put status: only a portal admin (on the portal school), for any user
   * active <-> disabled, pending -> active | disabled, never back to pending; a portal admin can not disable itself
   */
  putStatus: async (objID, objInfo, _ctx, action = Private.Action.PutStatus) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    // the response has the default projection (not the schools of the user)
    return await Public.putInternal(objID, objInfo, Validators.PutStatus, action, _ctx);
  },

  /**
   * activate (internal) called from users-auth at login: a pending user becomes active
   * a user that is not pending is not changed (an active user stays active, a disabled user stays disabled): the
   * status is changed only if it is still pending when it is written (one conditional write), so a disable done
   * meanwhile is never overwritten
   * returns { status, value } with the current status of the user, or { status, error }
   */
  activate: async (objID, _ctx) => {
    // active: not pending anymore (no expiry)
    const objInfo = { status: UsersConstants.Status.Active };
    const options = { filter: { status: UsersConstants.Status.Pending } };
    const r = await Public.putInternal(objID, objInfo, Validators.Activate, Private.Action.Activate, _ctx, options);
    if (r.status !== 409) {
      return r;
    }

    // not pending (anymore): the user is not changed, its current status is returned
    return await Private.getCurrentStatus(objID, _ctx);
  },

  /**
   * remove the users whose invitation was not used in time (pending and created longer than
   * ConfigSettings.getPendingExpiresIn ago): the user is deleted, its pending records in the schools are deleted and
   * its login too (the removed notification; the traces of an earlier account with the same id stay as they are)
   * (a pending portal admin too: while no portal admin is active, the next start invites the configured one again)
   * a failure is logged and the next users are still removed
   * returns { status, value: [ removed ids ] } or { status, error }
   */
  deleteExpiredPending: async (_ctx) => {
    const config = await Private.getConfig(_ctx);
    const expiresIn = ConfigSettings.getPendingExpiresIn() * 1000;
    const expiredBefore = new Date(Date.now() - expiresIn).toISOString();
    const filter = {
      filter: { status: UsersConstants.Status.Pending, createdTimestamp: { $lt: expiredBefore } },
      projection: { _id: 0, id: 1, email: 1 },
      limit: Private.PendingCleanupBatch,
    };
    // read on the primary: a user that logged in just before is still pending on a secondary, it would be removed
    const rUsers = await DbOpsUtils.getAll(config, filter, _ctx, { readPreference: DbOpsUtils.Constants.ReadPrimary });
    if (rUsers.error) {
      return rUsers;
    }

    const removedIDs = [];
    for (const user of rUsers.value) {
      console.log(`\n${UsersConstants.ServiceName}: the invitation of ${user.id} was not used in time: it is removed`);
      const r = await Public.delete(user.id, _ctx);
      if (r.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to remove the pending user ${user.id}: ${r.error.message}`
        );
        continue;
      }
      removedIDs.push(user.id);
    }

    return { status: 200, value: removedIDs };
  },

  putEmail: async (objID, objInfo, _ctx) => {
    // called from users-auth
    return await Public.putInternal(objID, objInfo, Validators.PutEmail, Private.Action.PutEmail, _ctx);
  },

  /**
   * post the agreements accepted by a user: only by the user itself (its own route, or users-auth when the account is
   * set up with the link of the user), all of them, each in its current version (the versions it read)
   * objInfo: { eula: version, terms: version, privacy: version }
   * the user keeps agreements: { <name>: { version, date, acceptedAt } }, with its event (which versions, and when)
   */
  postAgreements: async (objID, objInfo, _ctx) => {
    // nobody accepts for another user
    if (objID !== _ctx.userID) {
      const msg = 'Only the user itself accepts its agreements';
      return { status: 403, error: { message: msg, error: new Error(msg) } };
    }

    // validate: all the agreements, in their current versions
    const v = Validators.PostAgreements.validate(objInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, objInfo, _ctx);
    }

    // the agreements, with their dates and the time of the acceptance
    const acceptedAt = new Date().toISOString();
    const agreements = Object.fromEntries(
      Object.entries(UsersConstants.Agreements).map(([name, agreement]) => [
        name,
        { version: agreement.version, date: agreement.date, acceptedAt },
      ])
    );
    return await Public.putInternal(objID, { agreements }, Validators.Agreements, Private.Action.PostAgreements, _ctx);
  },

  /**
   * patch
   */
  patchInternal: async (objID, patchInfo, validator, action, _ctx) => {
    // validate
    const v = validator.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }
    patchInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    // the status is changed by putStatus (its guard: a user does not disable itself), never by a patch

    // { serviceName, collection, references, notifications.projection }
    const config = await Private.getConfig(_ctx);
    const projection = BaseServiceUtils.getProjection(config, _ctx); // combined default projection + notifications.projection

    // need to take diff before and after for users and trigger notification for deleted schools roles changes (read on
    // the primary: the diff decides the notification, a change made by the request before must be in it)
    const rget = await DbOpsUtils.getOne(config, objID, projection, _ctx, {
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    });
    if (rget.error) {
      return rget;
    }

    // populate references
    const configRef = { ...config, fillReferences: true };
    let rf = await ReferencesUtils.populateReferences(configRef, [patchInfo.set, patchInfo.add], _ctx);
    if (rf.error) {
      return rf;
    }

    // translate
    await Public.translate(patchInfo.set, _ctx);

    // a membership without roles is not a membership: removed with its last role (in the same patch)
    if (action === Private.Action.PatchSchool) {
      patchInfo.removeWhere = { schools: { roles: { $size: 0 } } };
    }

    // patch
    const r = await DbOpsUtils.patch(config, objID, patchInfo, projection, _ctx);
    if (r.error) {
      return r;
    }

    // the schools of the memberships it added, changed meanwhile (a school disabled): applied now
    await Private.updateReferencedSchools(patchInfo.add?.schools, _ctx);

    // raise event for patch
    await EventsRest.raiseEventForObject(UsersConstants.ServiceName, action, r.value, patchInfo, _ctx);

    // raise a notification for modified obj
    let rnp = BaseServiceUtils.getProjectedResponse(r, config.notifications.projection /* for sync+async */, _ctx);
    let rn = await UsersRest.raiseNotification(Private.Notification.Modified, [rnp.value], _ctx);

    // take the difference and notify the removed roles (roleRemoved: the user still exists, removed is only for a user
    // that does not exist anymore)
    let rdiff = { status: 200, value: Private.getSchoolsDiff(rget.value, r.value, patchInfo.remove?.schools) };
    if (Object.keys(rdiff.value.schools).length) {
      let rp = BaseServiceUtils.getProjectedResponse(rdiff, config.notifications.projection /* for sync+async */, _ctx);
      let rndiff = await UsersRest.raiseNotification(UsersConstants.Notification.RoleRemoved, [rp.value], _ctx);
    }

    // success
    return BaseServiceUtils.getProjectedResponse(r, null /*default projection */, _ctx);
  },

  /**
   * patch for a request: the user itself or a member of the current school (profile fields), or a portal admin (the name)
   */
  patch: async (objID, patchInfo, _ctx) => {
    const config = await Private.getConfig(_ctx);
    const rAccess = await Private.getAccess(config, objID, _ctx);
    if (rAccess.error) {
      return rAccess;
    }
    const access = rAccess.value;

    const validator = access === Private.Access.Portal ? Validators.PatchPortal : Validators.Patch;
    const r = await Public.patchInternal(objID, patchInfo, validator, Private.Action.Patch, _ctx);
    return Private.getResponseForAccess(r, access, _ctx);
  },

  /**
   * patch status: only a portal admin (on the portal school), for any user
   * active <-> disabled, pending -> active | disabled, never back to pending; a portal admin can not disable itself
   */
  patchStatus: async (objID, patchInfo, _ctx) => {
    if (!Private.isPortalTenant(_ctx)) {
      return Private.portalRequired();
    }

    // validate, then the same change as put (a deleted account is not changed)
    const v = Validators.PatchStatus.validate(patchInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, patchInfo, _ctx);
    }
    patchInfo = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    const r = await Public.putStatus(objID, patchInfo.set, _ctx, Private.Action.PatchStatus);
    return Private.getResponseForAccess(r, Private.Access.Portal, _ctx);
  },

  patchSchool: async (objID, patchInfo, _ctx) => {
    // called from users-auth by school admin
    return await Public.patchInternal(objID, patchInfo, Validators.PatchSchool, Private.Action.PatchSchool, _ctx);
  },

  /**
   * notification: the objects referenced by the users follow their sources (each source has its own flow)
   * - schools: the schools referenced by the memberships of the users (a deleted school: its memberships are removed)
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (notification, _ctx) => {
    // validate
    const v = NotificationsUtils.getNotificationSchema().validate(notification);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, notification, _ctx);
    }
    notification = v.value; // the validated value: converted (normalized emails, iso dates), no unknown keys

    switch (notification.serviceName) {
      case SchoolsRest.Constants.ServiceName:
        return await Private.onSchoolsNotification(notification, _ctx);
      default:
        console.log(
          `\n${UsersConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * translate
   */
  translate: async (obj, _ctx) => {
    const translations = {
      status: TranslationsUtils.string(obj?.status, _ctx),
    };
    return await TranslationsUtils.addTranslations(obj, translations, _ctx);
  },
};

module.exports = {
  ...Public,
  Validators,
  Constants: UsersConstants,
};
