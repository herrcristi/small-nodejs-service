/**
 * Schedules references classes service: what the schedules do when the classes change
 * it is called by schedules.references.service.js
 * a schedule keeps its class, with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const ClassesRest = require('../rest/classes.rest.js');
const SchedulesRest = require('../rest/schedules.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * notify the schedules that changed (modified): the students, professors and groups keep the class of their schedules
   * a failure is returned at the end, the next schedules are still notified
   * returns { status, value: [ ids ] } or { status, error }
   */
  notifyChangedSchedules: async (config, schedulesIDs, _ctx) => {
    const projection = { ...config.notifications.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let failure = null; // the first failure

    // some at a time: a schedule is read with its students, and a class can have very many schedules
    const chunks = CommonUtils.getChunks(schedulesIDs, SchedulesConstants.NotifyChunkSize);
    for (const ids of chunks) {
      // 1. the schedules were just written by updateMany (no object in its answer): read on the primary
      const rSchedules = await DbOpsUtils.getAllByIDs(config, ids, projection, _ctx, readOptions);
      if (rSchedules.error) {
        failure ??= rSchedules;
        continue;
      }

      // 2. notify them
      const logIDs = JSON.stringify(ids, CommonUtils.stringifyList);
      console.log(`\n${SchedulesConstants.ServiceName}: notify the changed schedules ${logIDs}`);
      await SchedulesRest.raiseNotification(Private.Notification.Modified, rSchedules.value, _ctx);
    }

    return failure || { status: 200, value: schedulesIDs };
  },

  /**
   * update the schedules of some classes, for a resync; the changed schedules are notified
   * classes: [{ id, name, modifiedCount, ... }] the classes, as they are now, or marked deleted
   * returns { status, value: count of the changed schedules } or { status, error }
   */
  updateSchedulesOfClasses: async (classes, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [classRef] = config.references; // class
    const changedSchedulesIDs = [];
    let failure = null;

    // 1. the schedules that have an older one (modifiedCount)
    for (const schoolClass of classes) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classRef, referencedClass, _ctx);
      if (rUpdate.error) {
        failure = rUpdate;
        break;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.push(id)); // a schedule has one class
    }

    // 2. the students, professors and groups keep the class of their schedules; also after a failure: the next try does
    // not find the schedules that were already changed
    const rNotify = await Private.notifyChangedSchedules(config, changedSchedulesIDs, _ctx);
    failure ??= rNotify.error ? rNotify : null;

    return failure || { status: 200, value: changedSchedulesIDs.length };
  },

  /**
   * get some deleted classes as the schedules keep them, marked deleted
   * classesIDs: the ids of the deleted classes
   * returns { status, value: [classes] } or { status, error }; without the ones that are marked already
   * example: the class math was deleted
   *   the class of its schedules: { id: 'math', name: 'Math', status: 'active', modifiedCount: 3 }
   *   returns: { status: 200, value: [{ id: 'math', name: 'Math', status: 'deleted', modifiedCount: 4 }] }
   */
  getDeletedClasses: async (classesIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [classRef] = config.references; // class
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const deletedClasses = [];

    for (const id of classesIDs) {
      // the newest one that the schedules have
      const filter = {
        filter: { 'class.id': id, 'class.status': { $ne: SchedulesConstants.ReferenceStatus.Deleted } },
        projection: { _id: 0, id: 1, class: 1 },
        sort: { 'class.modifiedCount': -1 },
        limit: 1,
      };
      const rSchedules = await DbOpsUtils.getAll(config, filter, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      const [schedule] = rSchedules.value;
      if (schedule) {
        deletedClasses.push(SchedulesService.getDeletedReference(schedule.class, classRef));
      }
    }

    return { status: 200, value: deletedClasses };
  },

  /**
   * mark the deleted classes in the schedules that still have them, for a resync of all the classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of all the classes
   * returns { status, value: count of the changed schedules } or { status, error }
   */
  resyncDeletedClasses: async (job, classesIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const haveOtherClass = {
      'class.id': { $nin: classesIDs },
      'class.status': { $ne: SchedulesConstants.ReferenceStatus.Deleted },
    };
    const filter = { filter: haveOtherClass, projection: { _id: 0, id: 1, 'class.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(classesIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules that have another class than these ones
      const rSchedules = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other classes: they were deleted, or they were created meanwhile (they are read by their ids)
      const schedulesClassesIDs = ReferencesUtils.getReferencesIDs(rSchedules.value, 'class');
      const otherIDs = schedulesClassesIDs.filter((id) => !knownIDs.has(id));
      const rClasses = await Public.onClassesResync(job, otherIDs, _ctx);
      if (rClasses.error) {
        return rClasses;
      }
      changedCount += rClasses.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many schedules can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * classes notification: the classes referenced by the schedules (class)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the class was deleted): the schedules keep the referenced class, with the status deleted (they are
   *   notified)
   * (a class is given to a schedule by the edit of the schedule, not by a notification)
   * the schedules whose class changed are notified (the students, professors and groups keep the class of their
   * schedules)
   * a failure is logged and the next classes are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onClassesNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return SchedulesService.errorNoTenant(_ctx);
    }

    const config = await SchedulesService.getConfig(_ctx);
    const [classRef] = config.references; // class
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next classes are still done)

    // the modified classes, where they are referenced
    for (const schoolClass of notification[Private.Notification.Modified] || []) {
      const referencedClass = CommonUtils.getProjectedObj(schoolClass, classRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, classRef, referencedClass, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced class ${schoolClass.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted classes: the schedules keep them, marked deleted (the schedules that have them are notified)
    for (const schoolClass of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: the schedules keep the deleted class ${schoolClass.id}, marked deleted`
      );
      const deletedClass = SchedulesService.getDeletedReference(schoolClass, classRef); // { id, name, ..., status: 'deleted' }
      const rDeleted = await DbOpsUtils.updateManyReferences(config, classRef, deletedClass, _ctx);
      if (rDeleted.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to mark the deleted class ${schoolClass.id}: ${rDeleted.error.message}`
        );
        failure ??= rDeleted;
        continue;
      }
      rDeleted.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the changed schedules are notified, also after a failure
    const rNotify = await Private.notifyChangedSchedules(config, [...changedSchedulesIDs], _ctx);
    return failure || rNotify;
  },

  /**
   * classes resync: update the schedules of some classes
   * job: the job of the work (JobsUtils.startJob)
   * classesIDs: the ids of the classes; one that the classes service does not have was deleted
   * returns { status, value: count of the changed schedules } or { status, error }
   */
  onClassesResync: async (job, classesIDs, _ctx) => {
    const [classRef] = SchedulesService.getReferences(); // class
    const projection = { ...classRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(classesIDs, SchedulesConstants.ResyncClassesChunkSize);
    for (const ids of chunks) {
      // 1. the classes, as they are now
      const rClasses = await ClassesRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rClasses.error) {
        return rClasses;
      }

      // 2. the classes that were not found were deleted: their schedules keep them, marked deleted
      const foundIDs = new Set(rClasses.value.map((schoolClass) => schoolClass.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      const rDeleted = await Private.getDeletedClasses(deletedIDs, _ctx);
      if (rDeleted.error) {
        return rDeleted;
      }

      // 3. update their schedules
      const classes = [...rClasses.value, ...rDeleted.value];
      const rSchedules = await Private.updateSchedulesOfClasses(classes, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the class of all the schedules (the regular resync), going through all the classes
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changed schedules } or { status, error }
   */
  resyncAllClasses: async (job, _ctx) => {
    const [classRef] = SchedulesService.getReferences(); // class
    const fields = Object.keys(classRef.projection);
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: SchedulesConstants.ResyncClassesChunkSize,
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

      // 2. update their schedules
      const rSchedules = await Private.updateSchedulesOfClasses(rClasses.value, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;
      rClasses.value.forEach((schoolClass) => classesIDs.push(schoolClass.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some schedules still have classes that were deleted
    const rDeleted = await Private.resyncDeletedClasses(job, classesIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
