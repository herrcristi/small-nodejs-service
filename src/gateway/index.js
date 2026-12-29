/**
 * Entry point of the gateway: a service on its own, the port of the api in front of the processes of the services when
 * they run in several (node gateway <mode>; npm run allremote, npm run clusters, npm run dockers start it with them)
 */
const CommonUtils = require('../core/utils/common.utils.js');

const ConfigServices = require('../services/config.services.js');
const ConfigSettings = require('../services/config.settings.js');
const Gateway = require('./gateway.js');

const Public = {
  /**
   * stop (SIGTERM, the stop of a container or a pod): the process ends; node, the first process of a container, does not
   * end on it by itself
   */
  stop: () => {
    console.log('\nGateway stopped');
    process.exit(0);
  },

  /**
   * start the gateway of a mode: on the port of the api (SMALL_API_PORT), in front of the processes of the mode
   * returns true when it listens; a wrong configuration stops it
   */
  start: async (mode) => {
    try {
      console.log(`\nInit gateway of the mode ${mode}`);

      // the debug mode (SMALL_API_DEBUG=1), told loudly; in production the proxies in front of it are required (the
      // processes know https and the address of the client from the gateway, which knows them from these proxies)
      CommonUtils.setDebug(ConfigSettings.isDebug());
      if (CommonUtils.isDebug()) {
        console.log(ConfigSettings.DebugWarning);
      } else if (!ConfigSettings.hasTrustProxy()) {
        throw new Error(ConfigSettings.TrustProxyMissing);
      }

      const port = Number(process.env.SMALL_API_PORT);
      if (!port) {
        throw new Error('Env var SMALL_API_PORT is not set');
      }

      // a mode with several processes: allremote, clusters
      const processes = ConfigServices.getProcesses(mode);
      if (!processes || processes.length < 2) {
        throw new Error(`No gateway for the mode ${mode}: only for a mode of several processes (allremote, clusters)`);
      }

      await Gateway.init(port, processes);

      console.log('\nGateway inited');

      return true;
    } catch (e) {
      console.log(`\nFailed to init gateway. Error: ${CommonUtils.getLogError(e)}`);
      process.exit(1);
    }
  },
};

// run (node gateway clusters), not required (the tests); stopped by SIGTERM, the stop of a container or a pod
if (require.main === module) {
  process.once('SIGTERM', Public.stop);

  // a file loaded with require has no await outside a function; a failed start ends the process
  /* no await */ Public.start(process.argv[2]);
}

module.exports = { ...Public };
