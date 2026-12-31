/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/admins`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/admins`,

  // service name
  ServiceName: 'admins',
  ServiceNameInternal: 'admins-internal',

  // Type
  Type: 'admin',

  // a resync compares this many admins with their users, then tells that it goes on: the ones that are different are
  // done one by one, as their notification does it
  ResyncUsersChunkSize: 1000,
};

module.exports = { ...Public };
