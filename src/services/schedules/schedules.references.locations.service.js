/**
 * Schedules references locations service: what the schedules do when the locations change
 * it is called by schedules.references.service.js
 * each time of a schedule keeps its location (schedules[].location), with the fields of SchedulesService.getReferences
 */
const DbOpsUtils = require('../../core/utils/db-ops.utils.js');
const CommonUtils = require('../../core/utils/common.utils.js');
const NotificationsUtils = require('../../core/utils/base-service.notifications.utils.js');
const JobsUtils = require('../../core/utils/base-service.jobs.utils.js');
const ReferencesUtils = require('../../core/utils/base-service.references.utils.js');

const LocationsRest = require('../rest/locations.rest.js');
const SchedulesConstants = require('./schedules.constants.js');
const SchedulesService = require('./schedules.service.js');

const Private = {
  Notification: NotificationsUtils.Constants.Notification,

  /**
   * update the schedules that have some locations, for a resync
   * locations: [{ id, name, modifiedCount, ... }] the locations, as they are now
   * returns { status, value: count of the changes } or { status, error }
   */
  updateSchedulesOfLocations: async (locations, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, locationsRef] = config.references; // schedules[].location
    let changedCount = 0;

    // one location at a time, like a notification: only the schedules that have an older one are updated
    for (const location of locations) {
      const referencedLocation = CommonUtils.getProjectedObj(location, locationsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, locationsRef, referencedLocation, _ctx);
      if (rUpdate.error) {
        return rUpdate;
      }
      changedCount += rUpdate.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * mark some deleted locations in the schedules that have them, for a resync
   * locationsIDs: the ids of the deleted locations
   * returns { status, value: count of the changes } or { status, error }
   * example: the location room1 was deleted, a schedule on two days
   *   before: [{ location: { id: 'room1', name: 'Room 1', status: 'active' } }, { location: { id: 'room2', ... } }]
   *   after:  [{ location: { id: 'room1', name: 'Room 1', status: 'deleted' } }, { location: { id: 'room2', ... } }]
   */
  markDeletedLocations: async (locationsIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const [, locationsRef] = config.references; // schedules[].location
    const { Deleted } = SchedulesConstants.ReferenceStatus;
    let changedCount = 0;

    for (const id of locationsIDs) {
      // only the status is changed: the schedules keep the name and the address that they have; the ones that are
      // marked already are not changed again
      const isNotMarked = { 'location.id': id, 'location.status': { $ne: Deleted } };
      const options = { filter: { schedules: { $elemMatch: isNotMarked } } };
      const deletedLocation = { id, status: Deleted };
      const rDeleted = await DbOpsUtils.updateManyReferences(config, locationsRef, deletedLocation, _ctx, options);
      if (rDeleted.error) {
        return rDeleted;
      }
      changedCount += rDeleted.value;
    }

    return { status: 200, value: changedCount };
  },

  /**
   * mark the deleted locations in the schedules that still have them, for a resync of all the locations
   * job: the job of the work (JobsUtils.startJob)
   * locationsIDs: the ids of all the locations
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncDeletedLocations: async (job, locationsIDs, _ctx) => {
    const config = await SchedulesService.getConfig(_ctx);
    const isOtherLocation = {
      'location.id': { $nin: locationsIDs },
      'location.status': { $ne: SchedulesConstants.ReferenceStatus.Deleted },
    };
    const haveOtherLocations = { schedules: { $elemMatch: isOtherLocation } };
    const filter = { filter: haveOtherLocations, projection: { _id: 0, id: 1, 'schedules.location.id': 1 } };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    const knownIDs = new Set(locationsIDs);
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next schedules that have other locations than these ones
      const rSchedules = await DbOpsUtils.enumAll(config, filter, iterator, _ctx, readOptions);
      if (rSchedules.error) {
        return rSchedules;
      }

      if (!rSchedules.value.length) {
        return { status: 200, value: changedCount }; // these were all
      }

      // 2. the other locations: they were deleted, or they were created meanwhile (they are read by their ids)
      const schedulesLocationsIDs = ReferencesUtils.getReferencesIDs(rSchedules.value, 'schedules[].location');
      const otherIDs = schedulesLocationsIDs.filter((id) => !knownIDs.has(id));
      const rLocations = await Public.onLocationsResync(job, otherIDs, _ctx);
      if (rLocations.error) {
        return rLocations;
      }
      changedCount += rLocations.value;
      otherIDs.forEach((id) => knownIDs.add(id)); // many schedules can have the same one: it is done once
    }
  },
};

const Public = {
  /**
   * locations notification: the locations referenced by the schedules (schedules[].location)
   * - modified: the referenced objects are updated (only the older ones, modifiedCount)
   * - removed (the location was deleted): the times keep the referenced location, with the status deleted
   * (a location is given by the edit of the schedule)
   * nothing is notified (the other services do not keep the locations of the schedules)
   * a failure is logged and the next locations are still done; the first failure is returned at the end
   * returns { status, value } or { status, error }
   */
  onLocationsNotification: async (notification, _ctx) => {
    if (!_ctx.tenantID) {
      return SchedulesService.errorNoTenant(_ctx);
    }

    const config = await SchedulesService.getConfig(_ctx);
    const [, locationsRef] = config.references; // schedules[].location
    const changedSchedulesIDs = new Set();
    let failure = null; // the first failure (the next locations are still done)

    // the modified locations, where they are referenced
    for (const location of notification[Private.Notification.Modified] || []) {
      const referencedLocation = CommonUtils.getProjectedObj(location, locationsRef.projection);
      const rUpdate = await DbOpsUtils.updateManyReferences(config, locationsRef, referencedLocation, _ctx);
      if (rUpdate.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to update the referenced location ${location.id}: ${rUpdate.error.message}`
        );
        failure ??= rUpdate;
        continue;
      }
      rUpdate.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    // the deleted locations: the times keep them, marked deleted
    for (const location of notification[Private.Notification.Removed] || []) {
      console.log(
        `\n${SchedulesConstants.ServiceName}: the schedules keep the deleted location ${location.id}, marked deleted`
      );
      const deletedLocation = SchedulesService.getDeletedReference(location, locationsRef); // { id, name, ..., status: 'deleted' }
      const rDeleted = await DbOpsUtils.updateManyReferences(config, locationsRef, deletedLocation, _ctx);
      if (rDeleted.error) {
        console.log(
          `\n${SchedulesConstants.ServiceName}: failed to mark the deleted location ${location.id}: ${rDeleted.error.message}`
        );
        failure ??= rDeleted;
        continue;
      }
      rDeleted.ids.forEach((id) => changedSchedulesIDs.add(id));
    }

    return failure || { status: 200, value: [...changedSchedulesIDs] };
  },

  /**
   * locations resync: update the schedules that have some locations
   * job: the job of the work (JobsUtils.startJob)
   * locationsIDs: the ids of the locations; one that the locations service does not have was deleted
   * returns { status, value: count of the changes } or { status, error }
   */
  onLocationsResync: async (job, locationsIDs, _ctx) => {
    const [, locationsRef] = SchedulesService.getReferences(); // schedules[].location
    const projection = { ...locationsRef.projection, _id: 0 };
    const readOptions = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    let changedCount = 0;

    const chunks = CommonUtils.getChunks(locationsIDs, SchedulesConstants.ResyncLocationsChunkSize);
    for (const ids of chunks) {
      // 1. the locations, as they are now
      const rLocations = await LocationsRest.getAllByIDs(ids, projection, _ctx, readOptions);
      if (rLocations.error) {
        return rLocations;
      }

      // 2. update the schedules that have them
      const rSchedules = await Private.updateSchedulesOfLocations(rLocations.value, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;

      // 3. the locations that were not found were deleted: the schedules keep them, marked deleted
      const foundIDs = new Set(rLocations.value.map((location) => location.id));
      const deletedIDs = ids.filter((id) => !foundIDs.has(id));
      const rDeleted = await Private.markDeletedLocations(deletedIDs, _ctx);
      if (rDeleted.error) {
        return rDeleted;
      }
      changedCount += rDeleted.value;

      // 4. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    return { status: 200, value: changedCount };
  },

  /**
   * resync the locations of all the schedules (the regular resync), going through all the locations
   * job: the job of the work (JobsUtils.startJob)
   * returns { status, value: count of the changes } or { status, error }
   */
  resyncAllLocations: async (job, _ctx) => {
    const [, locationsRef] = SchedulesService.getReferences(); // schedules[].location
    const fields = Object.keys(locationsRef.projection);
    const query = `projection=${fields.join(',')}`;
    const options = {
      chunkSize: SchedulesConstants.ResyncLocationsChunkSize,
      readPreference: DbOpsUtils.Constants.ReadPrimary,
    };
    const locationsIDs = [];
    let changedCount = 0;

    const iterator = {};
    for (;;) {
      // 1. the next locations, as they are now
      const rLocations = await LocationsRest.enumAll(query, iterator, _ctx, options);
      if (rLocations.error) {
        return rLocations;
      }

      if (!rLocations.value.length) {
        break; // these were all
      }

      // 2. update the schedules that have them
      const rSchedules = await Private.updateSchedulesOfLocations(rLocations.value, _ctx);
      if (rSchedules.error) {
        return rSchedules;
      }
      changedCount += rSchedules.value;
      rLocations.value.forEach((location) => locationsIDs.push(location.id));

      // 3. tell that the work goes on; the job was cancelled: the work stops
      const rJob = await JobsUtils.updateJob(job);
      if (rJob.error) {
        return rJob;
      }
    }

    // 4. some schedules still have locations that were deleted
    const rDeleted = await Private.resyncDeletedLocations(job, locationsIDs, _ctx);
    if (rDeleted.error) {
      return rDeleted;
    }

    return { status: 200, value: changedCount + rDeleted.value };
  },
};

module.exports = { ...Public };
