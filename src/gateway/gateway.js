/**
 * Gateway: the port of the api in front of the processes of the services, when they run in several (npm run allremote,
 * npm run clusters, npm run dockers); each request goes to the process of its service
 */
const GatewayProxy = require('./gateway.proxy.js');

const ConfigSettings = require('../services/config.settings.js');
const UsersAuthConstants = require('../services/users-auth/users-auth.constants.js');

const Public = {
  /**
   * init
   * processes: [{ name, services, host, port }] (ConfigServices.getProcesses): the public path of each service goes to
   * the process that runs it; the internal paths are not sent (only the services call them, directly)
   * a process with several pods: the requests of a session go to the same one (the cookie of the session)
   */
  init: async (port, processes) => {
    console.log('\nInit gateway');

    // [{ path: '/api/v1/schools', host: 'localhost', port: 8180 }, { path: '/api/v1/users-auth', ... }, ...]
    const routes = [];
    for (const serviceProcess of processes) {
      for (const service of serviceProcess.services) {
        routes.push({ path: service.ApiPath, host: serviceProcess.host, port: serviceProcess.port });
      }
    }

    // the proxies in front of it, as for the web server of a single process
    const settings = ConfigSettings.getWebServerSettings();
    return await GatewayProxy.init(port, routes, {
      trustProxy: settings.trustProxy,
      affinityCookie: UsersAuthConstants.AuthToken,
    });
  },
};

module.exports = { ...Public };
