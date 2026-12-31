/**
 * Users references schools service: what the users do when the schools change
 * it is called by users.references.service.js
 * a user keeps its schools[] (the memberships), with the fields of UsersService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const UsersConstants = require('./users.constants.js');
const UsersService = require('./users.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  // a school can have very many users: their ids are not needed, only how many were changed
  WithoutIDs: { withoutIDs: true },

  /**
   * remove a deleted school from its users, for a resync
   * returns { status, value: count of the changed users } or { status, error }
   */
  removeDeletedSchool: async (schoolID, _ctx) => {
    const config = await UsersService.getConfig(_ctx);
    const [schoolsRef] = config.references; // schools[]

    // 1. the users invited only to this school, that never logged in: removed with their login and their links
    const rPending = await UsersService.deletePendingOfSchool(config, schoolID, _ctx);
    if (rPending.error) {
      return rPending;
    }

    // 2. the other users lose their membership
    const rRemove = await DbOpsUtils.deleteManyReferences(
      config,
      schoolsRef,
      { id: schoolID },
      _ctx,
      Private.WithoutIDs
    );
    if (rRemove.error) {
      return rRemove;
    }

    return { status: 200, value: rPending.value.length + rRemove.value };
  },

  /**
   * remove the deleted schools from the users that still have them, for a resync of the Portal School
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changed users } or { status, error }
   */
  resyncDeletedSchools: async (job, _ctx) => {
    // 1. all the schools
    const rSchools = await SchoolsRest.getAll('projection=id', _ctx);
    if (rSchools.error) {
      return rSchools;
    }

    const schoolsIDs = rSchools.value.map((school) => school.id);

    const config = await UsersService.getConfig(_ctx);
    const haveOtherSchools = { schools: { $elemMatch: { id: { $nin: schoolsIDs } } } };
    const filter = { filter: haveOtherSchools, projection: { _id: 0, id: 1, 'schools.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(schoolsIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 2. the next users that have other schools than these ones
      const rUsers = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rUsers.error) {
        return rUsers;
      }

      if (!rUsers.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 3. the other schools: they were deleted, or they were created meanwhile (they are read by their ids)
      const usersSchoolsIDs = ReferencesUtils.getReferencesIDs(rUsers.value, 'schools[]');
      const otherIDs = usersSchoolsIDs.filter((id) => !knownIDs.has(id));
      const rOthers = await Public.onSchoolsResync(job, otherIDs, _ctx);
      if (rOthers.error) {
        return rOthers;
      }
      changedCount += rOthers.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many users can have the same one: it is done once
    }
  },
};

const Public = {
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
    const config = await UsersService.getConfig(_ctx);
    const [schoolsRef] = config.references; // the referenced schools (schools[]): the only references of the users
    let failure = null; // the first failure (the next schools are still done)

    // the modified schools, where they are referenced
    for (const school of notification[Private.Notification.Modified] || []) {
      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(
        config,
        schoolsRef,
        referencedSchool,
        _ctx,
        Private.WithoutIDs
      );
      if (rUpdate.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to update the referenced school ${school.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted schools
    for (const school of notification[Private.Notification.Removed] || []) {
      // the users invited only to this school, that never logged in: removed with their login and their links
      const rPending = await UsersService.deletePendingOfSchool(config, school.id, _ctx);
      if (rPending.error) {
        failure ??= rPending;
      }

      console.log(`\n${UsersConstants.ServiceName}: remove the deleted school ${school.id} from the users`);

      const referencedSchool = CommonUtils.getProjectedObj(school, schoolsRef.projection);
      const rRemove = await DbOpsUtils.deleteManyReferences(
        config,
        schoolsRef,
        referencedSchool,
        _ctx,
        Private.WithoutIDs
      );
      if (rRemove.error) {
        console.log(
          `\n${UsersConstants.ServiceName}: failed to remove the school ${school.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * schools resync: update the users of some schools
   * job: the job of the work (JobsUtils.startJob)
   * schoolsIDs: the ids of the schools; one that the schools service does not have was deleted
   * returns { status, value: count of the changed users } or { status, error }
   * example: the school A was renamed; the memberships of its users, their roles stay
   *   before: [{ id: 'A', name: 'North', roles: ['student'] }]
   *   after:  [{ id: 'A', name: 'South', roles: ['student'] }]
   */
  onSchoolsResync: async (job, schoolsIDs, _ctx) => {
    const config = await UsersService.getConfig(_ctx);
    const [schoolsRef] = config.references; // schools[]
    const projection = { ...schoolsRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    // 1. the schools, as they are now
    const rSchools = await SchoolsRest.getAllByIDs(schoolsIDs, projection, _ctx, readOptions);
    if (rSchools.error) {
      return rSchools;
    }

    const schools = new Map(rSchools.value.map((school) => [school.id, school]));

    for (const schoolID of schoolsIDs) {
      // 2. update its users; a school that was not found was deleted
      const school = schools.get(schoolID);
      const rUsers = school
        ? await DbOpsUtils.updateManyReferences(config, schoolsRef, school, _ctx, Private.WithoutIDs)
        : await Private.removeDeletedSchool(schoolID, _ctx);
      if (rUsers.error) {
        return rUsers;
      }
      changedCount += rUsers.value;

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the schools of the users (the regular resync): each school updates its own users
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changed users } or { status, error }
   */
  resyncAllSchools: async (job, _ctx) => {
    // 1. the users of this school
    const rSchool = await Public.onSchoolsResync(job, [_ctx.tenantID], _ctx);
    if (rSchool.error || !SchoolsRest.isPortalTenant(_ctx)) {
      return rSchool;
    }

    // 2. a deleted school has no resync anymore: the Portal School does it, for the users that still have the school
    const rDeleted = await Private.resyncDeletedSchools(job, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: rSchool.value + rDeleted.value };
  },
};

module.exports = { ...Public };
