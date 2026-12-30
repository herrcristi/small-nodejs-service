/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/schedules`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/schedules`,

  // service name
  ServiceName: 'schedules',
  ServiceNameInternal: 'schedules-internal',

  // Type
  Type: 'schedule',

  // status
  Status: {
    Pending: 'pending',
    Active: 'active',
    Disabled: 'disabled',
  },

  // the status of a referenced class or location that was deleted: the schedule keeps it with this status, so it still
  // shows what it was (it is not a status of a schedule: a schedule can not be given it)
  ReferenceStatus: {
    Deleted: 'deleted',
  },

  // freq
  Frequency: {
    Once: 'once',
    Weekly: 'weekly',
    BiWeekly: 'biWeekly',
    Monthly: 'monthly',
  },

  // a resync updates the schedules of this many classes, then notifies the ones that changed: with 100 schedules for
  // each class these are 10,000 schedules at most
  ResyncClassesChunkSize: 100,

  // a resync updates the schedules of this many locations, then tells its job that the work goes on: a location can
  // have thousands of schedules
  ResyncLocationsChunkSize: 100,

  // a resync reads this many groups, professors or students at a time and updates their schedules in one database call,
  // then tells its job that the work goes on
  // - a call can take 30 s: 1000 students at a time are a little faster, but they need more than that when some
  //   schedules have 20000 students each
  // - a group has all its students, so fewer groups are read together
  ResyncGroupsChunkSize: 20,
  ResyncProfessorsChunkSize: 100,
  ResyncStudentsChunkSize: 100,

  // the changed schedules are read and notified this many at a time: a schedule has its students, so it has 12 KB with
  // 30 of them, and all the schedules of 100 classes would need too much memory
  NotifyChunkSize: 500,
};

module.exports = { ...Public };
