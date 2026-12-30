/**
 * Professors references classes service: what the professors do when the classes change
 * it is called by professors.references.service.js
 * a professor keeps its classes[], with the fields of ProfessorsService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const ClassesRest = require('../rest/classes.rest.js');
const ProfessorsConstants = require('./professors.constants.js');
const ProfessorsService = require('./professors.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the professors that have some classes, for a resync
   * classes: [{ id, name, modifiedCount, ... }] the classes, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateProfessorsOfClasses: async (classes, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]

    let changedCount = 0;

    // one class at a time, like a notification: a class can have very many professors, updated some at a time
    for (const schoolClass of classes) {
      // the professor has the list of its classes, so no professor gets or loses one: only the older ones are updated
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classesRef, referencedClass, _ctx);
      if (rUpdate.error) {
        return rUpdate;
      }
      changedCount += rUpdate.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * delete the deleted classes from the professors that still have them, for a resync of all the classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of all the classes
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedClasses: async (job, classesIDs, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const haveOtherClasses = { classes: { $elemMatch: { id: { $nin: classesIDs } } } };
    const filter = { filter: haveOtherClasses, projection: { _id: 0, id: 1, 'classes.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(classesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next professors that have other classes than these ones
      const rProfessors = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rProfessors.error) {
        return rProfessors;
      }

      if (!rProfessors.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other classes: they were deleted, or they were created meanwhile (they are read by their ids)
      const professorsClassesIDs = ReferencesUtils.getReferencesIDs(rProfessors.value, 'classes[]');
      const otherIDs = professorsClassesIDs.filter((id) => !knownIDs.has(id));
      const rClasses = await Public.onClassesResync(job, otherIDs, _ctx);
      if (rClasses.error) {
        return rClasses;
      }
      changedCount += rClasses.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many professors can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * classes notification: the classes referenced by the professors
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the class is removed from the professors
   * (a class is given to a professor by the edit of the professor, not by a notification)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return ProfessorsService.errorNoTenant(_ctx);
    }

    const config = await ProfessorsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classesRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classesRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
      }
    }

    // the deleted classes
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${ProfessorsConstants.ServiceName}: remove the deleted class ${schoolClass.id} from the professors`
      );
      const rRemove = await DbOpsUtils.deleteManyReferences(config, classesRef, { id: schoolClass.id }, _ctx);
      if (rRemove.error) {
        console.log(
          `\n${ProfessorsConstants.ServiceName}: failed to remove the class ${schoolClass.id}: ${rRemove.error.message}`
        );
        failure ??= rRemove;
      }
    }

    return failure || { status: 200, value: true };
  },

  /**
   * classes resync: update the professors that have some classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of the classes; one that the classes service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onClassesResync: async (job, classesIDs, _ctx) => {
    const config = await ProfessorsService.getConfig(_ctx);
    const [, classesRef] = config.references; // classes[]
    const projection = { ...classesRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(classesIDs, DbOpsUtils.Constants.ChunkSize);
    for (const ids of chunks) {
      // 1. the classes, as they are now
      const rClasses = await ClassesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rClasses.error) {
        return rClasses;
      }

      // 2. update the professors that have them
      const rProfessors = await Private.updateProfessorsOfClasses(rClasses.value, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;

      // 3. the classes that were not found were deleted: they are deleted from the professors too
      const foundIDs = new Set(rClasses.value.map((schoolClass) => schoolClass.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      for (const id of deletedIDs) {
        const rDeleted = await DbOpsUtils.deleteManyReferences(config, classesRef, { id }, _ctx);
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
   * resync the classes of all the professors (the regular resync), going through all the classes
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllClasses: async (job, _ctx) => {
    const [, classesRef] = ProfessorsService.getReferences(); // classes[]
    const fields = Object.keys(classesRef.projection);
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: DbOpsUtils.Constants.ChunkSize,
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

      // 2. update the professors that have them
      const rProfessors = await Private.updateProfessorsOfClasses(rClasses.value, _ctx);
      if (rProfessors.error) {
        return rProfessors;
      }
      changedCount += rProfessors.value;
      rClasses.value.forEach((schoolClass) => classesIDs.push(schoolClass.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some professors still have classes that were deleted
    const rDeleted = await Private.resyncDeletedClasses(job, classesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
