/**
 * Entry point of the service
 */
const fs = require('fs');
const path = require('path');

const CommonUtils = require('./core/utils/common.utils.js');
const TranslationsUtils = require('./core/utils/translations.utils.js');
const WebServer = require('./web-server/web-server.js');
const WebServerConstants = require('./web-server/web-server.constants.js');
const ConfigServices = require('./services/config.services.js');
const ConfigSettings = require('./services/config.settings.js');

const { EventEmitter } = require('events');

/**
 * constants
 */
const Constants = {
  event: new EventEmitter(),
};

const Private = {
  /**
   * the start of the service (its promise, see init)
   */
  Started: null,

  /**
   * the example values of the secrets (src/.env.example): never accepted in production
   */
  SecretPlaceholders: ['00001111222233334444555566667777', 'bccc'.repeat(16)],

  /**
   * problems of the secrets: placeholders, weak values (few different characters), or the service to service
   * password equal to an auth password (the same key would protect sessions and internal calls)
   */
  evaluateSecrets: () => {
    const problems = [];
    for (const name of ['SMALL_API_SALT', 'SMALL_API_S2SPASS', 'SMALL_API_PREVAUTHPASS', 'SMALL_API_AUTHPASS']) {
      const value = process.env[name];
      if (Private.SecretPlaceholders.includes(value) || new Set(value).size < 10) {
        problems.push(`Env var ${name} is a placeholder or a weak value (generate it, see .env.example)`);
      }
    }

    const s2sPass = process.env.SMALL_API_S2SPASS;
    if ([process.env.SMALL_API_AUTHPASS, process.env.SMALL_API_PREVAUTHPASS].includes(s2sPass)) {
      problems.push('Env var SMALL_API_S2SPASS must be different from SMALL_API_AUTHPASS and SMALL_API_PREVAUTHPASS');
    }

    return problems;
  },

  /**
   * start the services of a process: the only one of the mode, or the one with this name
   */
  startServices: async (mode, processes, processName) => {
    const current = processName
      ? processes.find((serviceProcess) => serviceProcess.name === processName)
      : processes[0];
    if (!current) {
      throw new Error(`No process ${processName} in the mode ${mode}`);
    }

    // one of several processes: the services call each other over REST, so the internal routes are served
    const isOneOfSeveral = processes.length > 1;
    if (isOneOfSeveral) {
      process.env.SMALL_API_INTERNAL_ROUTES = 'true';
    }

    // init language
    for (const lang of WebServerConstants.Languages) {
      const stringsFile = path.resolve(__dirname, `translations/${lang}.json`);
      await TranslationsUtils.initStrings(lang, stringsFile);
      const emailsFile = path.resolve(__dirname, `translations/${lang}.emails.json`);
      await TranslationsUtils.initEmails(lang, emailsFile);
    }

    // init services
    await ConfigServices.init(mode, current.name);

    // init web server
    await WebServer.init(current.port);

    // the setup of the services (it calls other services): with several processes, tried again while the others start
    const attempts = isOneOfSeveral ? ConfigServices.Constants.SetupAttempts : 1;
    await ConfigServices.setup(attempts);
  },
};

const Public = {
  /**
   * the mode and the process of this start, from its arguments: node index.js <mode> <process name>
   * node index.js (npm start)                 -> { mode: 'alllocal' }
   * node index.js clusters events             -> { mode: 'clusters', processName: 'events' } (npm run clusters, a
   *                                              container of npm run dockers)
   * index.js required, not run (the tests)    -> { mode: 'alllocal' }
   */
  getStartArgs: (argv = process.argv, isRun = require.main === module) => {
    if (!isRun) {
      return { mode: ConfigServices.Constants.DefaultMode };
    }

    const [mode = ConfigServices.Constants.DefaultMode, processName] = argv.slice(2);
    return { mode, processName };
  },

  /**
   * init env
   */
  initEnv: async () => {
    process.env.NODE_ENV = process.env.NODE_ENV || 'production';
    console.log(`\nCurrent env: ${process.env.NODE_ENV}`);

    // the debug mode (SMALL_API_DEBUG=1): only on a development machine, told loudly
    CommonUtils.setDebug(ConfigSettings.isDebug());
    if (CommonUtils.isDebug()) {
      console.log(ConfigSettings.DebugWarning);
    }

    const expectedValues = [
      'SMALL_API_URL',
      'SMALL_UI_URL',
      'SMALL_API_PORT',

      'SMALL_API_AUTH_PROVIDER_TYPE',
      'SMALL_API_SALT',
      'SMALL_API_S2SPASS',
      'SMALL_API_PREVAUTHPASS',
      'SMALL_API_AUTHPASS',

      'SMALL_API_CORS_ORIGIN',

      'SMALL_API_SMTP_CONFIG',

      'SMALL_API_DATABASE_URL',
      'SMALL_API_DATABASE_DB',
      'SMALL_API_PORTAL_SCHOOL_ID',
    ];

    for (const val of expectedValues) {
      if (!process.env[val]) {
        console.log(`Env var ${val} is not set`);
        process.exit(1);
        return false;
      }
    }

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        process.env.SMALL_API_PORTAL_SCHOOL_ID
      )
    ) {
      console.log('Env var SMALL_API_PORTAL_SCHOOL_ID must be a UUID');
      process.exit(1);
      return false;
    }

    // the proxies in front of the api (one ends the TLS): required in production
    if (!CommonUtils.isDebug() && !ConfigSettings.hasTrustProxy()) {
      console.log(ConfigSettings.TrustProxyMissing);
      process.exit(1);
      return false;
    }

    // the secrets: refused in production, a warning in debug mode (local development with the example values)
    const problems = Private.evaluateSecrets();
    if (problems.length) {
      problems.forEach((problem) => console.log(problem));
      if (!CommonUtils.isDebug()) {
        process.exit(1);
        return false;
      }

      console.log('Debug mode: the secrets above are accepted only for local development');
    }

    // the operator named in the legal documents (they are accepted by every user): refused in production when it is
    // missing, a warning in debug mode (the documents show the names of the missing fields)
    const legalProblems = ConfigSettings.getLegalSettings().problems;
    if (legalProblems.length) {
      legalProblems.forEach((problem) => console.log(problem));
      if (!CommonUtils.isDebug()) {
        process.exit(1);
        return false;
      }

      console.log('Debug mode: the legal documents are shown without the missing operator details');
    }

    return true;
  },

  /**
   * stop (SIGTERM, the stop of a container or a pod): the process ends; node, the first process of a container, does not
   * end on it by itself
   */
  stop: () => {
    console.log('\nStopped');
    process.exit(0);
  },

  /**
   * init micro service: it is started once (when index.js is loaded), the next calls wait for the same start (the
   * tests: the service may have started before they listen to the inited event)
   * returns its promise: true when started
   */
  init: () => {
    Private.Started ??= Public.start();
    return Private.Started;
  },

  /**
   * start micro service (once, see init)
   * startArgs: { mode, processName? } the mode and the process of this start (getStartArgs)
   */
  start: async (startArgs = Public.getStartArgs()) => {
    try {
      console.log('\nInit service');

      // init env
      await Public.initEnv();

      // the processes of the services (npm run alllocal, allremote, clusters)
      const { mode, processName } = startArgs;
      const processes = ConfigServices.getProcesses(mode);
      if (!processes) {
        const modes = Object.keys(ConfigServices.Constants.Modes).join(', ');
        throw new Error(`Unknown mode ${mode}, expected one of: ${modes}`);
      }

      // several processes: each one is started on its own, with its name (npm run allremote, clusters, dockers start
      // all of them, and the gateway)
      if (processes.length > 1 && !processName) {
        const names = processes.map((serviceProcess) => serviceProcess.name).join(', ');
        throw new Error(
          `The mode ${mode} runs in several processes: node index.js ${mode} <process> for each one (${names}), ` +
            `and node gateway ${mode}`
        );
      }

      await Private.startServices(mode, processes, processName);

      // emit that service was inited
      console.log('\nService inited');
      Constants.event.emit('inited');

      return true;
    } catch (e) {
      console.log(`\nFailed to init service. Error: ${CommonUtils.getLogError(e)}`);
      process.exit(1);
    }
  },
};

// run (node index.js ...), not required by the tests: stopped by SIGTERM, the stop of a container or a pod
if (require.main === module) {
  process.once('SIGTERM', Public.stop);
}

// auto init
// a file loaded with require has no await outside a function; a failed init ends the process
/* no await */ Public.init();

module.exports = {
  ...Public,
  ...Constants,
};
