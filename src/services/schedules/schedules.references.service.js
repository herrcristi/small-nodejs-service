/**
 * Schedules references service: what the schedules do when the objects of the other services change
 * a schedule keeps its class, its locations, its professors, its groups and its students
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references
 * the references, with the fields that are kept, are in SchedulesService.getReferences
 * what the schedules do for each of these services is in its own file: schedules.references.<service>.service.js
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');

const SchoolsRest = require('../rest/schools.rest.js');
const ClassesRest = require('../rest/classes.rest.js');
const LocationsRest = require('../rest/locations.rest.js');
const StudentsRest = require('../rest/students.rest.js');
const ProfessorsRest = require('../rest/professors.rest.js');
const GroupsRest = require('../rest/groups.rest.js');
const JobsRest = require('../rest/jobs.rest.js');
const ResyncRest = require('../rest/resync.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');
const SchedulesReferencesClassesService = require('./schedules.references.classes.service.js');
const SchedulesReferencesLocationsService = require('./schedules.references.locations.service.js');
const SchedulesReferencesProfessorsService = require('./schedules.references.professors.service.js');
const SchedulesReferencesGroupsService = require('./schedules.references.groups.service.js');
const SchedulesReferencesStudentsService = require('./schedules.references.students.service.js');
const SchedulesReferencesSchoolsService = require('./schedules.references.schools.service.js');

const Private = {
  /**
   * resync all the references of all the schedules (the regular resync)
   * each reference comes from another service: when one of them fails (it is stopped), the others are still updated,
   * and the first failure is returned at the end
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAll: async (job, _ctx) => {
    const rClasses = await SchedulesReferencesClassesService.resyncAllClasses(job, _ctx);
    if (rClasses.status === JobsUtils.Constants.EndedStatus) {
      return rClasses; // the job was cancelled
    }

    const rLocations = await SchedulesReferencesLocationsService.resyncAllLocations(job, _ctx);
    if (rLocations.status === JobsUtils.Constants.EndedStatus) {
      return rLocations; // the job was cancelled
    }

    const rProfessors = await SchedulesReferencesProfessorsService.resyncAllProfessors(job, _ctx);
    if (rProfessors.status === JobsUtils.Constants.EndedStatus) {
      return rProfessors; // the job was cancelled
    }

    const rGroups = await SchedulesReferencesGroupsService.resyncAllGroups(job, _ctx);
    if (rGroups.status === JobsUtils.Constants.EndedStatus) {
      return rGroups; // the job was cancelled
    }

    const rStudents = await SchedulesReferencesStudentsService.resyncAllStudents(job, _ctx);

    const failure = [rClasses, rLocations, rProfessors, rGroups, rStudents].find((r) => r.error);
    if (failure) {
      return failure;
    }

    const othersCount = rProfessors.value + rGroups.value + rStudents.value;
    return { status: 200, value: rClasses.value + rLocations.value + othersCount };
  },

  /**
   * update the schedules that reference some changed objects of another service
   * job: the job of the work (JobsUtils.startJob)
   * referencesInfo: { referenceServiceName, referenceIDs, previousIDs? } the service that has the changed objects,
   *   their ids, and the previous ids of the ones that got another id
   *   {}: all the references of the schedules (the regular resync)
   * returns { status, value: count of the changes } or { status, error }
   */
  onResync: async (job, referencesInfo, _ctx) => {
    const { referenceServiceName, referenceIDs = [], previousIDs = [] } = referencesInfo;
    // the professors and the students: the schedules can still have the previous id
    // example: [{ id: 'jane', previousID: 'old1' }] -> ['jane', 'old1']
    const allIDs = [...referenceIDs, ...previousIDs.map(({ previousID }) => previousID)];
    switch (referenceServiceName) {
      case undefined:
        return await Private.resyncAll(job, _ctx);

      case ClassesRest.Constants.ServiceName:
        return await SchedulesReferencesClassesService.onClassesResync(job, referenceIDs, _ctx);

      case LocationsRest.Constants.ServiceName:
        return await SchedulesReferencesLocationsService.onLocationsResync(job, referenceIDs, _ctx);

      case ProfessorsRest.Constants.ServiceName:
        return await SchedulesReferencesProfessorsService.onProfessorsResync(job, allIDs, _ctx);

      case GroupsRest.Constants.ServiceName:
        return await SchedulesReferencesGroupsService.onGroupsResync(job, referenceIDs, _ctx);

      case StudentsRest.Constants.ServiceName:
        return await SchedulesReferencesStudentsService.onStudentsResync(job, allIDs, _ctx);

      default:
        console.log(
          `\n${SchedulesConstants.ServiceName}: the resync of ${referenceServiceName} is ignored (no reference to it)`
        );
        return { status: 200, value: 0 };
    }
  },

  /**
   * do the work of a resync, then finish its job; it never throws: nobody waits for it
   * job, referencesInfo: see onResync
   */
  doResync: async (job, referencesInfo, _ctx) => {
    let r = null;
    try {
      r = await Private.onResync(job, referencesInfo, _ctx);
    } catch (e) {
      console.log(`\n${SchedulesConstants.ServiceName}: the resync has thrown: ${CommonUtils.getLogError(e)}`);
      r = { status: 500, error: { message: e.message, error: e } };
    }

    await JobsUtils.finishJob(job, r);
  },
};

const Public = {
  /**
   * notification: the objects referenced by the schedules follow their sources (each source has its own flow)
   * - classes: the referenced classes (the schedules whose class changed are notified)
   * - locations: the referenced locations of the inner schedules
   * - professors, groups, students: where they are referenced (a deleted one is removed)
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
        return await SchedulesReferencesSchoolsService.onSchoolsNotification(notification, _ctx);

      case ClassesRest.Constants.ServiceName:
        return await SchedulesReferencesClassesService.onClassesNotification(notification, _ctx);

      case LocationsRest.Constants.ServiceName:
        return await SchedulesReferencesLocationsService.onLocationsNotification(notification, _ctx);

      case ProfessorsRest.Constants.ServiceName:
        return await SchedulesReferencesProfessorsService.onProfessorsNotification(notification, _ctx);

      case GroupsRest.Constants.ServiceName:
        return await SchedulesReferencesGroupsService.onGroupsNotification(notification, _ctx);

      case StudentsRest.Constants.ServiceName:
        return await SchedulesReferencesStudentsService.onStudentsNotification(notification, _ctx);

      default:
        console.log(
          `\n${SchedulesConstants.ServiceName}: notification of ${notification.serviceName} ignored (no reference to it)`
        );
        return { status: 200, value: false };
    }
  },

  /**
   * resync (is internal): the resync service calls it, to update the schedules as their references are now
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   *   job: { id, tenantID } the job of the work, created by the resync service, and the school it is in
   *   referenceServiceName, referenceIDs: only the schedules that reference these objects (their notification was
   *     lost); without them: all the schedules (the regular resync)
   *   previousIDs: the ones of these objects that got another id
   * returns { status: 202, value: { id } } the job, before the work, or { status, error }: nothing is done
   */
  resync: async (resyncInfo, _ctx) => {
    if (!_ctx.tenantID) {
      return SchedulesService.errorNoTenant(_ctx);
    }

    // validate
    const v = NotificationsUtils.getResyncSchema().validate(resyncInfo);
    if (v.error) {
      return CommonUtils.getSchemaValidationError(v, resyncInfo, _ctx);
    }
    const { job: jobInfo, ...referencesInfo } = v.value;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. do the work, then finish the job
    // the work can be longer than the call of the resync service (30 s), which is answered now
    /* no await */ Private.doResync(rJob.value, referencesInfo, { ..._ctx });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
