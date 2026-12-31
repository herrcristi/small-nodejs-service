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

  // a resync reads this many groups at a time, with the ids of their students
  ResyncGroupsChunkSize: 100,

  // the same for the schedules: a schedule can have as many students as a group
  ResyncSchedulesChunkSize: 100,

  // a resync updates the students of these groups or schedules in several database calls, each one with this many
  // students at most, because a call has 30 s: a student keeps the schedules of its groups, so it can be large
  // example: 10,000 students of 44 KB (100 schedules in their group) need about 6 s when all of them are different
  ResyncStudentsChunkSize: 10000,

  // a resync updates the students of this many classes, then tells that it goes on: a class can have many students,
  // 10 classes of 10,000 students need about 8 s when all of them are different
  ResyncClassesChunkSize: 10,

  // a resync compares this many students with their users, then tells that it goes on: the ones that are different are
  // done one by one, as their notification does it
  ResyncUsersChunkSize: 1000,
};

module.exports = { ...Public };
