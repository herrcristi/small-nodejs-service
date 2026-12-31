/**
 * Students references classes service: what the students do when the classes change
 * it is called by students.references.service.js
 * a student keeps its classes[], with the fields of StudentsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const ClassesRest = require('../rest/classes.rest.js');
const StudentsConstants = require('./students.constants.js');
const StudentsService = require('./students.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  // a class can have very many students: their ids are not needed, only how many were changed
  WithoutIDs: { withoutIDs: true },

  /**
   * update the students that have some classes, for a resync
   * classes: [{ id, name, modifiedCount, ... }] the classes, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateStudentsOfClasses: async (classes, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]

    let changedCount = 0;

    // one class at a time, like a notification: a class can have very many students, updated some at a time
    for (const schoolClass of classes) {
      // the student has the list of its classes, so no student gets or loses one: only the older ones are updated
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(
        config,
        classesRef,
        referencedClass,
        _ctx,
        Private.WithoutIDs
      );
      if (rUpdate.error) {
        return rUpdate;
      }
      changedCount += rUpdate.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * delete the deleted classes from the students that still have them, for a resync of all the classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of all the classes
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedClasses: async (job, classesIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const haveOtherClasses = { classes: { $elemMatch: { id: { $nin: classesIDs } } } };
    const filter = { filter: haveOtherClasses, projection: { _id: 0, id: 1, 'classes.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(classesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next students that have other classes than these ones
      const rStudents = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rStudents.error) {
        return rStudents;
      }

      if (!rStudents.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other classes: they were deleted, or they were created meanwhile (they are read by their ids)
      const studentsClassesIDs = ReferencesUtils.getReferencesIDs(rStudents.value, 'classes[]');
      const otherIDs = studentsClassesIDs.filter((id) => !knownIDs.has(id));
      const rClasses = await Public.onClassesResync(job, otherIDs, _ctx);
      if (rClasses.error) {
        return rClasses;
      }
      changedCount += rClasses.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many students can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * classes notification: the classes referenced by the students
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the class is removed from the students
   * (a class is given to a student by the edit of the student, not by a notification)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return StudentsService.errorNoTenant(_ctx);
    }

    const config = await StudentsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(
        config,
        classesRef,
        referencedClass,
        _ctx,
        Private.WithoutIDs
      );
      if (rUpdate.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted classes
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(`\n${StudentsConstants.ServiceName}: remove the deleted class ${schoolClass.id} from the students`);
      const rRemove = await DbOpsUtils.deleteManyReferences(
        config,
        classesRef,
        { id: schoolClass.id },
        _ctx,
        Private.WithoutIDs
      );
      if (rRemove.error) {
        console.log(
          `\n${StudentsConstants.ServiceName}: failed to remove the class ${schoolClass.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * classes resync: update the students that have some classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of the classes; one that the classes service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onClassesResync: async (job, classesIDs, _ctx) => {
    const config = await StudentsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    const projection = { ...classesRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(classesIDs, StudentsConstants.ResyncClassesChunkSize);
    for (const ids of chunks) {
      // 1. the classes, as they are now
      const rClasses = await ClassesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rClasses.error) {
        return rClasses;
      }

      // 2. update the students that have them
      const rStudents = await Private.updateStudentsOfClasses(rClasses.value, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;

      // 3. the classes that were not found were deleted: they are deleted from the students too
      const foundIDs = new Set(rClasses.value.map((schoolClass) => schoolClass.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      for (const id of deletedIDs) {
        const rDeleted = await DbOpsUtils.deleteManyReferences(config, classesRef, { id }, _ctx, Private.WithoutIDs);
        if (rDeleted.error) {
          return rDeleted;
        }
        changedCount += rDeleted.value;
      }

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the classes of all the students (the regular resync), going through all the classes
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllClasses: async (job, _ctx) => {
    const [, classesRef] = StudentsService.getReferences(); // classes[]
    const fields = Object.keys(classesRef.projection);
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: StudentsConstants.ResyncClassesChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const classesIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next classes, as they are now
      const rClasses = await ClassesRest.enumAll(query, iterator, _ctx, options);
      if (rClasses.error) {
        return rClasses;
      }

      if (!rClasses.value.length) {
        break; // these were all
      }

      // 2. update the students that have them
      const rStudents = await Private.updateStudentsOfClasses(rClasses.value, _ctx);
      if (rStudents.error) {
        return rStudents;
      }
      changedCount += rStudents.value;
      rClasses.value.forEach((schoolClass) => classesIDs.push(schoolClass.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some students still have classes that were deleted
    const rDeleted = await Private.resyncDeletedClasses(job, classesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
