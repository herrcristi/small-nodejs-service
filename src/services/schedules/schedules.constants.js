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
};

module.exports = { ...Public };
