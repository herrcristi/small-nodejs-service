/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/groups`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/groups`,

  // service name
  ServiceName: 'groups',
  ServiceNameInternal: 'groups-internal',

  // Type
  Type: 'group',

  // status
  Status: {
    Pending: 'pending',
    Active: 'active',
    Disabled: 'disabled',
  },

  // a resync goes through this many groups at a time, with the ids of all their students
  ResyncGroupsChunkSize: 100,

  // a resync reads this many students at a time and updates their groups in one database call, then tells its job that
  // the work goes on; a call can take 30 s, and a group with very many students takes longer
  ResyncStudentsChunkSize: 500,
};

module.exports = { ...Public };
