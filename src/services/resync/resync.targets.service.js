/**
 * Resync targets service: the services that the resync service calls, and how it calls them
 *
 * nothing is configured here for a service: each service gives its references (the ones that fill its objects) at the
 * start of the process (init, see config.services.js)
 * example: { students: [{ fieldName: 'classes[]', service: ClassesRest, projection }, ...], classes: [] }
 *   the students service has references, so it is called to update its students; the classes service has none
 *
 * a call between services has 30 s, and the work of a target service can be longer, so the work has a job
 * example: the students of the school A
 * 1. the resync service calls the students service with the inner job J2: resync({ job: { id: 'J2', tenantID: 'A' } })
 * 2. the students service starts J2 and answers 202
 * 3. the students service updates its own students, some at a time, and J2 after each step
 * 4. the resync service reads J2 every few seconds, until its end (ResyncJobsService.waitForEnd)
 *
 * a work that is stopped in the middle, or done twice, is not a problem: an object that was already updated is not
 * different anymore, and an object that another request changed meanwhile is not overwritten
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');

const AdminsRest = require('../rest/admins.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const EventsRest = require('../rest/events.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const LocationsRest = require('../rest/locations.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const SchoolsRest = require('../rest/schools.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const UsersAuthRest = require('../rest/users-auth.rest.js');
const UsersRest = require('../rest/users.rest.js');
const ResyncConstants = require('./resync.constants.js');
const ResyncJobsService = require('./resync.jobs.service.js');

const { State } = JobsRest.Constants;

const Private = {
  /**
   * the services that can be called; a new service is added here
   * the order: a service is before the ones that reference its objects, because its changes can change them too
   *   example: a missing student is created, then the groups are updated with it
   *   (some services reference each other, like the students and the groups: the students are first, because a group
   *   has the list of its students)
   * resync.targets.service.test.js checks that no service is missing, and the order
   */
  Services: [
    SchoolsRest,
    UsersRest,
    UsersAuthRest,
    ClassesRest,
    LocationsRest,
    AdminsRest,
    ProfessorsRest,
    StudentsRest,
    GroupsRest,
    SchedulesRest,
    EventsRest,
    JobsRest,
  ],

  /**
   * the references of the services, by service (init)
   */
  References: {},

  /**
   * the wrapper of a service, undefined for an unknown service
   * example: 'students' -> StudentsRest
   */
  getServiceRest: (serviceName) => {
    return Private.Services.find((rest) => rest.Constants.ServiceName === serviceName);
  },
};

const Public = {
  /**
   * init: the references of all the services
   * references: { students: [{ fieldName: 'classes[]', service: ClassesRest, projection }, ...], ... }
   */
  init: (references) => {
    Private.References = references;
  },

  /**
   * the names of the services, in their order: ['schools', 'users', ...]
   */
  getServicesNames: () => {
    return Private.Services.map((rest) => rest.Constants.ServiceName);
  },

  /**
   * if a service can be called for the changes of another one; both names come with a request, so others are refused
   * serviceName: the service that has the changes, targetServiceName: the service that is called
   * example:
   *   classes, students -> true: the students reference their classes
   *   users, users-auth -> true: the users-auth service removes the logins of the deleted users
   *   schools, jobs     -> true: the jobs service drops the collection of a deleted school
   *   classes, jobs     -> false
   */
  isTargetService: (serviceName, targetServiceName) => {
    // only known services
    if (!Private.getServiceRest(serviceName) || !Private.getServiceRest(targetServiceName)) {
      return false;
    }

    // every service keeps something of a school: its objects, or the memberships of the users
    if (serviceName === SchoolsRest.Constants.ServiceName) {
      return true;
    }

    // the logins are not references, but the one of a deleted user is removed
    const isUsersService = serviceName === UsersRest.Constants.ServiceName;
    if (isUsersService && targetServiceName === UsersAuthRest.Constants.ServiceName) {
      return true;
    }

    // the services whose objects reference the changed ones
    const references = Private.References[targetServiceName] || [];
    return references.some(({ service }) => service.Constants.ServiceName === serviceName);
  },

  /**
   * the services that are called to update all the references of a school (the tenant of _ctx)
   * returns their names, in their order:
   *   a school: the ones that have references: ['users', 'admins', 'professors', 'students', 'groups', 'schedules']
   *   the Portal School: ['users', 'users-auth']
   */
  getTargetServicesNames: (_ctx) => {
    // the Portal School has no students, no classes, ... of its own; it does what is in no school: the users that still
    // have a deleted school, and the logins of the deleted users
    if (SchoolsRest.isPortalTenant(_ctx)) {
      return [UsersRest.Constants.ServiceName, UsersAuthRest.Constants.ServiceName];
    }

    return Public.getServicesNames().filter((serviceName) => Private.References[serviceName]?.length);
  },

  /**
   * call a target service to update its objects as their references are now, and wait for the end of its work
   * lockedTargetService: the target service of the school, locked by this work (ResyncLocksService)
   * innerJob: { id, jobID, targetServiceName, _ctx } the job of the work (ResyncJobsService)
   * referencesInfo: { referenceServiceName, referenceIDs, previousIDs? } only the objects that reference these ones, or
   *   {} for all the objects of the target service
   * returns { status, value: count of the changed objects } or { status, error }: 410 when its job was cancelled (see
   *   ResyncJobsService.waitForEnd)
   */
  resyncTargetService: async (lockedTargetService, innerJob, referencesInfo, _ctx) => {
    const { targetServiceName } = innerJob;

    // 1. call it
    // example: { job: { id: 'J2', tenantID: 'A' }, referenceServiceName: 'classes', referenceIDs: ['math'] }
    const resyncInfo = {
      job: { id: innerJob.id, tenantID: innerJob._ctx.tenantID },
      ...referencesInfo,
    };

    let r = null;
    try {
      r = await Private.getServiceRest(targetServiceName).resync(resyncInfo, _ctx);
    } catch (e) {
      // the target service is in the same process and it has thrown: a failure like the others
      r = { status: 500, error: { message: e.message, error: e } };
    }

    // 2. the call failed, or only its answer was lost: then the job was started, and the work goes on
    if (r.error) {
      console.log(
        `\n${ResyncConstants.ServiceName}: the call of ${targetServiceName} failed: ${r.status} ${r.error.message}`
      );
      const rJob = await ResyncJobsService.get(innerJob);
      const isStarted = !rJob.error && rJob.value.state !== State.NotStarted;
      if (!isStarted) {
        // a call that arrives later does nothing, its job has ended
        await ResyncJobsService.end(innerJob, State.Failed);
        return r;
      }
    }

    // 3. wait for the end of the work
    return await ResyncJobsService.waitForEnd(lockedTargetService, innerJob, _ctx);
  },

  /**
   * notify a target service again of the deleted schools: it has a collection for each school, and drops the ones of
   * these schools
   * schoolsIDs: the ids of some changed schools, only the deleted ones are notified
   * returns { status, value: count of the deleted schools } or { status, error }; it never throws
   */
  notifyDeletedSchools: async (targetServiceName, schoolsIDs, _ctx) => {
    try {
      // 1. the schools that the schools service does not have anymore
      const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
      const rSchools = await SchoolsRest.getAllByIDs(schoolsIDs, { _id: 0, id: 1 }, _ctx, readOptions);
      if (rSchools.error) {
        return rSchools;
      }

      const existingIDs = new Set(rSchools.value.map((school) => school.id));
      const deletedSchools = schoolsIDs.filter((id) => !existingIDs.has(id)).map((id) => ({ id }));
      if (!deletedSchools.length) {
        return { status: 200, value: 0 };
      }

      // 2. the same notification as the one of the schools service when it deleted them
      // example: { serviceName: 'schools', removed: [{ id: 'A' }] }
      const notification = {
        serviceName: SchoolsRest.Constants.ServiceName,
        [NotificationsUtils.Constants.Notification.Removed]: deletedSchools,
      };
      const rNotify = await Private.getServiceRest(targetServiceName).notification(notification, _ctx);
      return rNotify.error ? rNotify : { status: 200, value: deletedSchools.length };
    } catch (e) {
      return { status: 500, error: { message: e.message, error: e } };
    }
  },
};

module.exports = { ...Public };
