/**
 * the settings of the application from its environment (see src/.env.example), with their defaults
 * the core (src/core) is a library that other applications can share: it never reads the environment of this
 * application, it receives these settings
 */
const WebServerUtils = require('../core/web-server/web-server.utils.js');

const CacheConstants = require('./cache/cache.constants.js');

const Private = {
  /**
   * the values of a setting that is a list of names: 'connections=16;timeout=30s' -> { connections: '16', timeout: '30s' }
   * (any of the names, in any order, separated by ';' or ','); an unknown name is logged and ignored
   */
  getNamedValues: (settingName, names) => {
    const values = {};
    const settings = `${process.env[settingName] || ''}`.split(/[;,]/);
    for (const setting of settings) {
      const [name, value = ''] = setting.split('=');
      const key = name.trim();
      if (!key) {
        continue;
      }

      if (!names.includes(key)) {
        console.log(`\n${settingName}: unknown name '${key}' is ignored`);
        continue;
      }

      values[key] = value.trim();
    }

    return values;
  },

  /**
   * a positive whole number, written with or without its unit; the default for a missing or a wrong value
   * example: '30s', 's' -> 30; '64MB', 'MB' -> 64; '64', 'MB' -> 64; 'many' or '0' -> the default
   */
  getPositiveNumber: (text, unit, defaultValue) => {
    const value = `${text || ''}`;
    const number = Number(value.endsWith(unit) ? value.slice(0, -unit.length) : value);
    return Number.isInteger(number) && number > 0 ? number : defaultValue;
  },
};

const Public = {
  // the start log of the debug mode: it is seen in the logs of the process
  DebugWarning:
    '\n*** DEBUG MODE (SMALL_API_DEBUG=1): no rate limits, no https, the errors are answered with their details, the ' +
    'example secrets are accepted. Only for a development machine ***',

  /**
   * debug mode, only on a development machine: SMALL_API_DEBUG=1; any other value, or none, is production (NODE_ENV
   * does not turn it on)
   */
  isDebug: () => {
    return process.env.SMALL_API_DEBUG === '1';
  },

  /**
   * if the api trusts the proxies in front of it (SMALL_API_TRUST_PROXY, as the web server reads it): in production one
   * of them ends the TLS (the api listens on http), and https and the address of the client are known only from them
   * 'loopback, uniquelocal' -> true; '' or 'true' (every address, never trusted) -> false
   */
  hasTrustProxy: () => {
    return WebServerUtils.getTrustProxy(process.env.SMALL_API_TRUST_PROXY) !== false;
  },

  // the error of a production start without the proxies it trusts
  TrustProxyMissing:
    'Env var SMALL_API_TRUST_PROXY is not set: in production the api is behind a TLS proxy, set the proxies it trusts',

  // how long a pending user (an invitation that was not used) or a pending school (a signup without a login) is kept,
  // in seconds: 72 hours by default (as long as the setup link of an invitation)
  PendingExpiresIn: 72 * 60 * 60,

  /**
   * how long a pending user or a pending school is kept, in seconds: SMALL_API_PENDING_EXPIRES_IN (a positive whole
   * number of seconds), PendingExpiresIn otherwise
   */
  getPendingExpiresIn: () => {
    const seconds = Number(process.env.SMALL_API_PENDING_EXPIRES_IN);
    return Number.isInteger(seconds) && seconds > 0 ? seconds : Public.PendingExpiresIn;
  },

  // how long an event (the log of the actions: the global log and the log of each school) is kept, in seconds: 5 years
  // of 365 days by default (the privacy policy says only: a limited time, long enough for security and accountability)
  EventsExpiresIn: 5 * 365 * 24 * 60 * 60,

  /**
   * how long an event is kept, in seconds: SMALL_API_EVENTS_EXPIRES_IN (a positive whole number of seconds),
   * EventsExpiresIn otherwise
   * example: '31536000' -> one year; not set, '0' or 'five years' -> 5 years
   */
  getEventsExpiresIn: () => {
    const seconds = Number(process.env.SMALL_API_EVENTS_EXPIRES_IN);
    return Number.isInteger(seconds) && seconds > 0 ? seconds : Public.EventsExpiresIn;
  },

  // the names of SMALL_API_DATABASE_LIMITS and the limits of the database manager they set
  DatabaseLimitNames: {
    connections: 'maxPoolSize', // the connections of a process to each member of the replica set
    connwaitmax: 'waitQueueTimeout', // how long a request waits for a free connection, in seconds
    timeout: 'queryTimeout', // how long a database call may run, in seconds
  },

  // the names whose value is a time in seconds, written with or without the unit ('30s' or '30')
  DatabaseLimitTimes: ['connwaitmax', 'timeout'],

  /**
   * the limits of the database (core/utils/database-manager): SMALL_API_DATABASE_LIMITS is
   * 'connections=16;connwaitmax=30s;timeout=30s' (any of them, in any order, separated by ';' or ','); the database
   * manager checks the values and uses its defaults for the missing or wrong ones (16 connections, 30 s, 30 s); an
   * unknown name is logged and ignored
   */
  getDatabaseLimits: () => {
    const names = Object.keys(Public.DatabaseLimitNames);
    const values = Private.getNamedValues('SMALL_API_DATABASE_LIMITS', names);

    const limits = {};
    for (const [name, value] of Object.entries(values)) {
      // a time: the seconds, without the unit
      const isTime = Public.DatabaseLimitTimes.includes(name);
      limits[Public.DatabaseLimitNames[name]] = isTime ? value.replace(/s$/, '') : value;
    }

    return limits;
  },

  // the most that the cache of a process has of the sessions, and of the users, in MB: 64 by default for each
  CacheSize: 64,

  // how long an object that is not used stays in the cache, in seconds: 24 hours by default; each use starts this time
  // again (a changed object leaves the cache at its change)
  CacheExpiresIn: 24 * 60 * 60,

  /**
   * the limits of the cache of the sessions and of the users: SMALL_API_CACHE_LIMITS is 'size=64MB;ttl=86400s;users=128MB'
   * (any of them, in any order, separated by ';' or ','): size is the limit of each of the two, its name (users,
   * users-auth-sessions) gives one its own limit, ttl is how long an object that is not used is cached; a missing or a
   * wrong value is the default (64 MB, 24 hours), an unknown name is logged and ignored
   * returns { ttl, size, sizes }: ttl in seconds, the sizes in bytes
   * example: { ttl: 86400, size: 67108864, sizes: { users: 134217728 } }
   */
  getCacheLimits: () => {
    const collectionNames = Object.values(CacheConstants.Collections);
    const values = Private.getNamedValues('SMALL_API_CACHE_LIMITS', ['size', 'ttl', ...collectionNames]);

    const megabyte = 1024 * 1024;
    const size = Private.getPositiveNumber(values.size, 'MB', Public.CacheSize);
    const ttl = Private.getPositiveNumber(values.ttl, 's', Public.CacheExpiresIn);
    const sizes = {};
    for (const collectionName of collectionNames) {
      if (values[collectionName] !== undefined) {
        sizes[collectionName] = Private.getPositiveNumber(values[collectionName], 'MB', size) * megabyte;
      }
    }

    return { ttl, size: size * megabyte, sizes };
  },

  // how far after the port of the api the processes of the services are, when they run in several (npm run allremote,
  // npm run clusters, npm run dockers): 8080 -> 8180, 8181, ...
  ProcessesPortOffset: 100,

  /**
   * the port of the first process of the services when they run in several (npm run allremote, npm run clusters, npm
   * run dockers), the next ones are on the next ports: SMALL_API_PROCESSES_PORT (a port number), the port of the api
   * (SMALL_API_PORT) + ProcessesPortOffset otherwise (8080 -> 8180)
   */
  getProcessesPort: () => {
    const port = Number(process.env.SMALL_API_PROCESSES_PORT);
    if (Number.isInteger(port) && port > 0 && port < 65536) {
      return port;
    }

    return Number(process.env.SMALL_API_PORT) + Public.ProcessesPortOffset;
  },

  /**
   * the host of a process of the services when they run in several (npm run allremote, npm run clusters, npm run
   * dockers): SMALL_API_PROCESSES_HOST, where {name} is the name of the process, localhost otherwise
   * example: '{name}' (the containers, named after their process), 'events' -> 'events'; not set -> 'localhost'
   */
  getProcessesHost: (name) => {
    const host = `${process.env.SMALL_API_PROCESSES_HOST || ''}`.trim() || 'localhost';
    return host.replaceAll('{name}', name);
  },

  // the fields of SMALL_API_LEGAL_CONFIG: the operator of the application, named in its legal documents (the end user
  // license agreement, the terms and conditions, the privacy policy)
  LegalFields: ['name', 'address', 'email', 'country'],

  /**
   * the operator of the application, named in its legal documents: SMALL_API_LEGAL_CONFIG is a JSON object
   * { name, address, email, country } (the legal name, the address, the contact email, the country of the governing law)
   * returns { value: { name, address, email, country }, problems: [ text ] }: the fields that are missing or empty are
   * problems (the start refuses them in production) and are shown as their name in brackets ([name])
   */
  getLegalSettings: () => {
    const problems = [];
    let config = {};
    try {
      config = JSON.parse(process.env.SMALL_API_LEGAL_CONFIG || '{}') || {};
    } catch (e) {
      problems.push('Env var SMALL_API_LEGAL_CONFIG is not a JSON object');
    }

    const value = {};
    for (const field of Public.LegalFields) {
      const text = typeof config[field] === 'string' ? config[field].trim() : '';
      if (!text) {
        problems.push(`Env var SMALL_API_LEGAL_CONFIG has no ${field} (the operator named in the legal documents)`);
      }

      value[field] = text || `[${field}]`;
    }

    return { value, problems };
  },

  /**
   * the settings of the web server (core/web-server): the origins allowed by CORS (SMALL_API_CORS_ORIGIN, a list
   * separated by commas, and the url of the api SMALL_API_URL, the Origin of the calls between services), the url of
   * the api (SMALL_API_URL: the host of the redirects to https), the proxies in front of it (SMALL_API_TRUST_PROXY) and
   * the rate limits (SMALL_API_RATE_LIMIT_*); the web server checks them and uses its defaults for the missing ones
   */
  getWebServerSettings: () => {
    const corsOrigins = `${process.env.SMALL_API_CORS_ORIGIN || ''}`.split(',');
    corsOrigins.push(`${process.env.SMALL_API_URL || ''}`);
    return {
      corsOrigins,
      apiUrl: process.env.SMALL_API_URL,
      trustProxy: process.env.SMALL_API_TRUST_PROXY,
      rateLimits: {
        max: process.env.SMALL_API_RATE_LIMIT_MAX,
        loginMax: process.env.SMALL_API_RATE_LIMIT_LOGIN_MAX,
        loginAccountMax: process.env.SMALL_API_RATE_LIMIT_LOGIN_ACCOUNT_MAX,
        resetMax: process.env.SMALL_API_RATE_LIMIT_RESET_MAX,
      },
    };
  },
};

module.exports = { ...Public };
