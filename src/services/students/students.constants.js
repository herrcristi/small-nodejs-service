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

  // a resync updates the students of this many classes, then tells that it goes on: a class can have many students,
  // 10 classes of 10,000 students need about 8 s when all of them are different
  ResyncClassesChunkSize: 10,

  // a resync compares this many students with their users, then tells that it goes on: the ones that are different are
  // done one by one, as their notification does it
  ResyncUsersChunkSize: 1000,
};

module.exports = { ...Public };
