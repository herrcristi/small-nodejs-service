/**
 * Schedules references service: what the schedules do when the objects of the other services change
 * a schedule keeps its class, its locations, its professors, its groups and its students
 * - notification: another service tells about its changes
 * - resync: some notifications were lost, the resync service asks to update the references (a placeholder)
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
   * returns { status: 202, value: { id } } the job, or { status, error }
   * a placeholder: no schedule is updated yet, the job ends with 0 changed objects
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
    const jobInfo = v.value.job;

    // 1. start the job; it has already ended when the resync service does not wait for this call anymore
    const jobConfig = { service: JobsRest, messages: ResyncRest.Constants.JobMessages };
    const rJob = await JobsUtils.startJob(jobConfig, jobInfo, _ctx);
    if (rJob.error) {
      return rJob;
    }

    // 2. there is no work yet: finish the job
    console.log(`\n${SchedulesConstants.ServiceName}: the resync is not implemented yet, no schedule is updated`);
    await JobsUtils.finishJob(rJob.value, { status: 200, value: 0 });

    // 3. the resync service reads the end of the job
    return { status: 202, value: { id: jobInfo.id } };
  },
};

module.exports = { ...Public };
