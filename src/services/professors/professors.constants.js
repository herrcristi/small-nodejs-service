/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths
  ApiPath: `${WebConstants.BaseApiPath}/professors`,
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/professors`,

  // service name
  ServiceName: 'professors',
  ServiceNameInternal: 'professors-internal',

  // Type
  Type: 'professor',

  // a resync compares this many professors with their users, then tells that it goes on: the ones that are different
  // are done one by one, as their notification does it
  ResyncUsersChunkSize: 1000,
};

module.exports = { ...Public };
