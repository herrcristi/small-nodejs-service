/**
 * Communications service
 *
 * helps with communication between services
 * can be done in 2 ways, either direct or via rest calls
 */

const axios = require('axios');

const CommonUtils = require('./common.utils.js');
const RestApiUtils = require('./rest-api.utils.js');
const JwtUtils = require('./jwt.utils.js');

const Constants = {
  Timeout: 30000 /* 30s */,
  Refused: 'The request was refused', // a refused call (400) without a reason
};

const Private = {
  /**
   * service to service token: how long it is valid, and how far in the future its time can be (clocks differ)
   */
  S2STokenTTL: 60 * 1000, // 1m
  S2STokenClockSkew: 5 * 1000, // 5s

  /**
   * the ids of the service tokens already used (jti -> time when it expires), so a token is used only once
   */
  UsedS2STokens: new Map(),

  /**
   * remember a token id, and forget the expired ones
   * returns false when the token id was already used
   */
  useS2SToken: (jti, now) => {
    for (const [id, expires] of Private.UsedS2STokens) {
      if (expires < now) {
        Private.UsedS2STokens.delete(id);
      }
    }

    if (Private.UsedS2STokens.has(jti)) {
      return false;
    }
    Private.UsedS2STokens.set(jti, now + Private.S2STokenTTL + Private.S2STokenClockSkew);
    return true;
  },

  /**
   * the error of a service token that is refused
   */
  invalid: (msg) => ({ status: 401, error: { message: msg, error: new Error(msg) } }),

  /**
   * check a service token for a request: it decrypts, its time is not older than its validity nor in the future, and
   * it is for this method and path; it is not marked as used here (restValidation does it, once)
   * returns { status, value: s2sData } or { status, error }
   */
  checkS2SToken: (s2sToken, method, path, _ctx) => {
    // decode
    const rs = JwtUtils.decrypt(s2sToken, Private.Config.issuer, _ctx, [Private.Config.s2sPass]);
    if (rs.error) {
      return rs;
    }
    const s2sData = rs.value;

    // check the time: a valid time, not older than the validity, not in the future (more than the clock skew)
    const now = Date.now();
    const time = Date.parse(s2sData.timestamp);
    if (!Number.isFinite(time) || time + Private.S2STokenTTL < now || time > now + Private.S2STokenClockSkew) {
      return Private.invalid('Token is expired');
    }

    // check the token is for this request: the same method and path
    const tokenPath = Private.getPath(s2sData.url);
    if (s2sData.method !== method || !tokenPath || tokenPath !== path) {
      return Private.invalid('Token is not for this request');
    }

    return { status: 200, value: s2sData };
  },

  /**
   * the path of a url, or undefined
   */
  getPath: (url) => {
    try {
      return new URL(url).pathname;
    } catch (e) {
      return undefined;
    }
  },

  /**
   * services inside local prop will be called directly
   * {
   *   issuer,
   *   s2sPass,
   *   origin, // the Origin of the calls (the url of the api: allowed by the CORS check of the called service)
   *   local: {
   *    'service1': service1,
   *    'service2': service2
   * },
   * rest: {
   *    'service1': { protocol, host, port, path }
   *  }} }
   */
  Config: null,

  /**
   * rest call
   * config: { serviceName, method, path, query?, body?, headers?, options? }
   * options: { readPreference? } the options of a read, sent in the service token: only a service can set them, and
   *   the called route gives them to its read (restValidation)
   */
  restCall: async (config, _ctx) => {
    console.log(`\nRest api call: ${JSON.stringify(CommonUtils.protectData(config), null, 2)}`);

    let srvConfigUri = Private.Config.rest[config.serviceName];
    if (!srvConfigUri) {
      return {
        status: 400,
        error: { message: `No service ${config.serviceName}`, error: new Error(`No service ${config.serviceName}`) },
      };
    }
    let srvUri = `${srvConfigUri.protocol || 'https'}://${srvConfigUri.host}:${srvConfigUri.port || 80}${
      srvConfigUri.path
    }${config.path}`;

    config.method = config.method?.toUpperCase();
    if (config.method === 'GET' && config.query) {
      srvUri += `?${config.query}`;
    }

    console.log(`\nCurrent url to call: ${config.method} ${srvUri}`);

    const time = CommonUtils.getStartTime();

    // service2service auth
    // the token is for this request only (method and url), for a short time, and only once (jti)
    const s2sData = {
      _ctx, // original ctx
      method: config.method.toUpperCase(),
      url: srvUri,
      timestamp: new Date().toISOString(), // the time of the clock: it is compared with the one of the called service
      jti: CommonUtils.uuidc(),
      options: config.options, // the options of a read, for the called route
    };
    const s2sToken = JwtUtils.encrypt(s2sData, Private.Config.issuer, _ctx, Private.Config.s2sPass);

    // call axios
    try {
      let r = await axios({
        method: config.method,
        url: srvUri,
        headers: {
          ...config.headers,
          'x-tenant-id': _ctx.tenantID,
          'x-tenant-name': _ctx.tenantName,
          'x-request-id': _ctx.reqID,
          'x-lang': _ctx.lang,
          'x-forwarded-for': _ctx.ipAddress,
          'x-user-id': _ctx.userID,
          'x-user-name': _ctx.username,
          'x-s2s-token': s2sToken.value,
          'content-type': 'application/json',
          origin: Private.Config.origin, // the url of the api, allowed by the CORS check of the called service
        },
        data: config.body,
        timeout: config.timeout || Constants.Timeout,
        validateStatus: (status) => config.validateStatus /*for testing*/ ?? true /* dont throw exception*/,
      });

      console.log(
        `\nCalling ${config.method} ${srvUri} returned status: ${r.status}, body: ${
          CommonUtils.isDebug() ? JSON.stringify(r.data || '').slice(0, 2000) : '***'
        }. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // failed: a refused request (400) keeps the reason the service gave (its detail), which the caller sends to the
      // user; so its message never has the address of the service (that one is only in the error, for the log)
      if (r.status >= 300) {
        const failed = `Calling ${config.method} ${srvUri} failed with status ${r.status}`;
        let message = failed;
        if (r.status === 400) {
          message = r.data?.detail || Constants.Refused;
        }
        return { status: r.status, error: { message, error: new Error(failed) } };
      }

      // success
      return { status: r.status, value: r.data };
    } catch (e) {
      console.log(
        `\nCalling ${config.method} ${srvUri} failed: ${e?.message}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 500, error: { message: e?.message, error: e?.message } };
    }
  },
};

const Public = {
  /**
   * init
   * parse config and save it to be used later in calls
   */
  init: async (config) => {
    // save it
    Private.Config = config;
    Private.Config.local = Private.Config.local || {};
    Private.Config.rest = Private.Config.rest || {};

    console.log(`\nCurrent communication config, local service: ${JSON.stringify(Object.keys(config.local), null, 2)}`);
    console.log(`\nCurrent communication config, remote service: ${JSON.stringify(config.rest, null, 2)}`);
  },

  getConfig: async () => {
    return Private.Config;
  },

  /**
   * rest call
   * config: { serviceName, method, path, query?, body?, headers? }
   */
  restCall: async (config, _ctx) => {
    return await Private.restCall(config, _ctx);
  },

  /**
   * rest call validation for s2s token
   * returns { status, value: s2sData } or { status, error }; s2sData.options: the options of the read the calling
   * service asked (restCall)
   */
  restValidation: (s2sToken, _ctx) => {
    // decode, the time, the same method and path
    const rs = Private.checkS2SToken(s2sToken, _ctx.reqMethod, _ctx.reqPath, _ctx);
    if (rs.error) {
      return rs;
    }
    const s2sData = rs.value;

    // check the token is used only once
    if (!s2sData.jti || !Private.useS2SToken(s2sData.jti, Date.now())) {
      return Private.invalid('Token was already used');
    }

    _ctx.initialMethod = s2sData._ctx.initialMethod || s2sData._ctx.reqMethod;
    _ctx.initialUrl = s2sData._ctx.initialUrl || s2sData._ctx.reqUrl;
    _ctx.callerMethod = s2sData._ctx.reqMethod;
    _ctx.callerUrl = s2sData._ctx.reqUrl;

    // some properties should be kept from original request
    _ctx.tenantID = s2sData._ctx.tenantID;
    _ctx.tenantName = s2sData._ctx.tenantName;
    _ctx.reqID = s2sData._ctx.reqID;
    _ctx.lang = s2sData._ctx.lang;
    _ctx.ipAddress = s2sData._ctx.ipAddress;
    _ctx.userID = s2sData._ctx.userID;
    _ctx.username = s2sData._ctx.username;

    console.log('\nS2S received call', _ctx);

    return { status: 200, value: s2sData };
  },

  /**
   * a request of another service: a valid service token for this request, not used yet (the route uses it, once:
   * restValidation); the rate limits do not count the calls of the services
   */
  isS2SRequest: (req) => {
    const s2sToken = req.headers?.['x-s2s-token'];
    if (!s2sToken) {
      return false;
    }

    const rs = Private.checkS2SToken(s2sToken, req.method?.toUpperCase(), req.path, {});
    return !rs.error && !!rs.value.jti && !Private.UsedS2STokens.has(rs.value.jti);
  },

  /**
   * call either local or rest
   * config: { serviceName, method, path, query?, body?, headers?, localCall:{ fn, params?: {} } }
   * examples
   *  login  body: { id, password }
   *  logout body: { }
   *  signup body: { email, password, name, birthday, phoneNumber?, address, school: { name, description } },
   *  invite body: { email, school: { role } } - schoolID is _ctx.tenantID
   */
  call: async (config, _ctx) => {
    const localService = Private.Config.local[config.serviceName];
    if (localService) {
      return await localService[config.localCall.fn](...Object.values(config.localCall.params || {}), _ctx);
    }
    return await Private.restCall(config, _ctx);
  },

  /**
   * get all
   * queryParams
   * options: { readPreference? } the options of the read (DbOpsUtils.getAll): passed to a local service, sent in the
   *   service token of a REST call
   */
  getAll: async (serviceName, queryParams, _ctx, options) => {
    const localService = Private.Config.local[serviceName];
    if (localService) {
      // convert query to mongo build filter: { filter, projection, limit, skip, sort }
      const rf = await RestApiUtils.buildFilterFromReq({ query: queryParams }, null /* schema */, _ctx);
      if (rf.error) {
        return rf;
      }
      const filter = rf.value;

      return await localService.getAll(filter, _ctx, options);
    }

    // TODO get in chunks
    const config = { serviceName, method: 'GET', path: '', query: queryParams, options };
    let r = await Private.restCall(config, _ctx);
    if (r.error) {
      return r;
    }
    return { status: 200, value: r.value.data, meta: r.value.meta };
  },

  /**
   * get all by ids with projection
   * projection: {id:1, name:1, ...}
   * options: { readPreference? } the options of the read (DbOpsUtils.getAllByIDs): passed to a local service, sent in
   *   the service token of a REST call
   */
  getAllByIDs: async (serviceName, ids, projection, _ctx, options) => {
    const localService = Private.Config.local[serviceName];
    if (localService) {
      return await localService.getAllByIDs(ids, projection, _ctx, options);
    }

    let query = ``;
    if (projection) {
      query += `projection=${Object.keys(projection).join(',')}&`;
    }

    //  get in chunks due to limited size of url
    let data = [];
    const chunks = CommonUtils.getChunks(ids, 50);
    for (const chunkIDs of chunks) {
      const chunkQuery = `${query}id=${chunkIDs.join(',')}`;
      const config = { serviceName, method: 'GET', path: '', query: chunkQuery, options };
      let r = await Private.restCall(config, _ctx);
      if (r.error) {
        return r;
      }
      data = data.concat(r.value.data);
    }

    return { status: 200, value: data };
  },

  /**
   * get one
   */
  getOne: async (serviceName, objID, projection, _ctx) => {
    const config = {
      serviceName,
      method: 'GET',
      path: `/${objID}`,
      query: projection ? `projection=${Object.keys(projection).join(',')}` : '',
      localCall: { fn: 'getOne', params: { objID, projection } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * post
   */
  post: async (serviceName, objInfo, _ctx) => {
    const config = {
      serviceName,
      method: 'POST',
      path: '',
      body: objInfo,
      localCall: { fn: 'post', params: { objInfo } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * delete
   */
  delete: async (serviceName, objID, _ctx) => {
    const config = {
      serviceName,
      method: 'DELETE',
      path: `/${objID}`,
      localCall: { fn: 'delete', params: { objID } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * put
   */
  put: async (serviceName, objID, objInfo, _ctx, field = '') => {
    const localFn = `put${field === 'id' ? 'ID' : CommonUtils.capitalize(field)}`; // put, putID, putPassword etc
    const extraPath = field ? `/${field}` : ''; // '', '/id', '/password' etc

    const config = {
      serviceName,
      method: 'PUT',
      path: `/${objID}${extraPath}`,
      body: objInfo,
      localCall: { fn: localFn, params: { objID, objInfo } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * patch
   */
  patch: async (serviceName, objID, patchInfo, _ctx, field = '') => {
    const localFn = `patch${field === 'id' ? 'ID' : CommonUtils.capitalize(field)}`; // patch, patchID, patchPassword, etc
    const extraPath = field ? `/${field}` : ''; // '', '/id', '/password', etc

    const config = {
      serviceName,
      method: 'PATCH',
      path: `/${objID}${extraPath}`,
      body: patchInfo,
      localCall: { fn: localFn, params: { objID, patchInfo } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * notification
   * notification: { serviceName, added?, modified?, removed? }
   */
  notification: async (serviceName, notification, _ctx) => {
    const config = {
      serviceName,
      method: 'POST',
      path: '/notifications',
      body: notification,
      localCall: { fn: 'notification', params: { notification } },
    };
    return await Public.call(config, _ctx);
  },

  /**
   * validate
   * objInfo: { method, route, token }
   */
  validate: async (serviceName, objInfo, cookieTokenName, _ctx) => {
    const config = {
      serviceName,
      method: 'GET',
      path: '/validate',
      query: `method=${objInfo.method}&route=${encodeURIComponent(objInfo.route)}`,
      headers: {
        cookie: `${cookieTokenName}=${objInfo.token}`,
      },
      localCall: { fn: 'validate', params: { objInfo } },
    };
    return await Public.call(config, _ctx);
  },
};

module.exports = { ...Public };
