/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/students`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/students`,

  // service name
  ServiceName: 'students',
  ServiceNameInternal: 'students-internal',

  // Type
  Type: 'student',

  // a resync updates the students of this many groups in one database call, which has 30 s at most: with 1000 students
  // in each group this is a change of 100,000 references, about 8 s when all of them are different
  ResyncGroupsChunkSize: 100,

  // the same for the students of this many schedules: a schedule can have as many students as a group
  ResyncSchedulesChunkSize: 100,
};

module.exports = { ...Public };
