/**
 * Communications service
 *
 * helps with communication between services
 * can be done in 2 ways, either direct or via rest calls
 */

const axios = require('axios');

const AffinityUtils = require('./affinity.utils.js');
const CommonUtils = require('./common.utils.js');
const RestApiUtils = require('./rest-api.utils.js');
const JwtUtils = require('./jwt.utils.js');

const Constants = {
  Timeout: 30000 /* 30s */,
  Refused: 'The request was refused', // a refused call (400) without a reason

  /**
   * getAll: how many objects are read at once, the most that a list route gives (RestApiUtils MaxLimit)
   * (the limit of 16 MB of the database is for one object, an answer with many objects is read by its driver in batches)
   */
  ChunkSize: 10000,

  /**
   * getAllByIDs: how many ids are read in one call, the most that its route accepts (RestApiUtils MaxIDs); 10000 are not
   * faster, and the answer is twice as large in the memory of both services
   */
  IDsChunkSize: 5000,

  /**
   * a failed call that can pass is tried again (see Private.isRetried): this many attempts in all, the first pause
   * before the next one (in ms: it doubles after each attempt, up to MaxDelay)
   */
  Retry: {
    Attempts: 4,
    Delay: 200,
    MaxDelay: 2000,
  },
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
   * the service token of each request, decrypted (request -> { status, value } or { status, error }): several checks of
   * a request need it, it is decrypted once; it is gone with the request
   */
  DecryptedS2STokens: new WeakMap(),

  /**
   * remember a token id, and forget the expired ones
   * the ids are in the order of their use, so in the order in which they expire: it stops at the first one still valid,
   * the others are not read at each call (there can be thousands of them)
   * returns false when the token id was already used
   */
  useS2SToken: (jti, now) => {
    for (const [id, expires] of Private.UsedS2STokens) {
      if (expires >= now) {
        break;
      }

      Private.UsedS2STokens.delete(id);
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
   * the service token of a request, decrypted at its first check only
   * returns { status, value: s2sData } or { status, error }
   */
  decryptS2SToken: (req, _ctx) => {
    let r = Private.DecryptedS2STokens.get(req);
    if (!r) {
      const s2sToken = req.headers['x-s2s-token'];
      r = JwtUtils.decrypt(s2sToken, Private.Config.issuer, _ctx, [Private.Config.s2sPass]);
      Private.DecryptedS2STokens.set(req, r);
    }

    return r;
  },

  /**
   * check the service token of a request: it decrypts, its time is not older than its validity nor in the future, and
   * it is for this method and path; it is not marked as used here (restValidation does it, once)
   * returns { status, value: s2sData } or { status, error }
   */
  checkS2SToken: (req, method, path, _ctx) => {
    // decode
    const rs = Private.decryptS2SToken(req, _ctx);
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
   * the errors of a call that did not reach the service (nothing was done there): it can always be sent again
   */
  NotReachedCodes: ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT'],

  /**
   * the errors of a call whose connection closed before its answer (it may have been done): only a call that can be
   * repeated is sent again
   * a call over its time limit (Constants.Timeout) is not one of them, also when its answer stopped half way: axios
   * answers ECONNABORTED to both. The service is slow or overloaded, it is not sent again (only a notification is)
   */
  ConnectionClosedCodes: ['ECONNRESET', 'EPIPE'],

  /**
   * the answers of a proxy that could not reach the service, or did not get its answer in time (502, 504): a call that
   * can be repeated is sent again; 503 never is: the service or its database is overloaded (no free connection in time,
   * a call over its time limit), and under high usage a call sent again adds load where there is already too much (the
   * caller answers 503, its client tries later)
   */
  ProxyStatuses: [502, 504],

  /**
   * a call that can be repeated, with the same effect:
   * - a read (isRead: a POST that only reads, see getAllByIDs)
   * - a put: it sets the whole state
   * - a notification (repeatable): a referenced object is written only when it is older (DbOpsUtils.updateManyReferences)
   */
  isRepeatable: (config) => {
    const isReadOrPut = config.isRead === true || ['GET', 'PUT'].includes(config.method?.toUpperCase());
    return config.repeatable === true || isReadOrPut;
  },

  /**
   * a failed call that is sent again:
   * - any call that did not reach the service (it was stopped, it starts again: a deploy)
   * - a call that can be repeated, whose connection closed before its answer, or answered by a proxy that could not
   *   reach the service (502, 504)
   * - a notification that failed (500: a write of a handler failed, like a primary that stepped down; the handlers do
   *   it again, they are idempotent)
   * r: { status, error, notReached?, connectionClosed? }
   */
  isRetried: (config, r) => {
    if (!r.error) {
      return false;
    }
    if (r.notReached) {
      return true;
    }

    if (!Private.isRepeatable(config)) {
      return false;
    }

    if (r.connectionClosed || Private.ProxyStatuses.includes(r.status)) {
      return true;
    }

    return config.repeatable === true && r.status === 500;
  },

  /**
   * the pause before the next attempt: it doubles after each one (Delay, 2 x Delay, ... up to MaxDelay), and a part of
   * it is random, so the callers of a service that stopped do not all come back at the same time
   * attempt 1: 100 to 200 ms, attempt 2: 200 to 400 ms, attempt 3: 400 to 800 ms (Delay 200)
   */
  getRetryDelay: (attempt) => {
    const delay = Math.min(Constants.Retry.MaxDelay, Constants.Retry.Delay * 2 ** (attempt - 1));
    return Math.round(delay / 2 + Math.random() * (delay / 2));
  },

  /**
   * a call, tried again (Constants.Retry.Attempts in all) while it fails in a way that can pass (isRetried)
   * send: one attempt of the call, returns { status, value } or { status, error, notReached?, connectionClosed? }
   */
  withRetries: async (config, send) => {
    for (let attempt = 1; ; attempt++) {
      const r = await send();
      if (attempt >= Constants.Retry.Attempts || !Private.isRetried(config, r)) {
        // the answer, without the reason of the failure (only for the retries)
        const { notReached, connectionClosed, ...answer } = r;
        return answer;
      }

      const delay = Private.getRetryDelay(attempt);
      console.log(
        `\nCall ${config.method} ${config.serviceName}${config.path} failed (${r.status} ${r.error.message}), ` +
          `attempt ${attempt}/${Constants.Retry.Attempts}: again in ${delay} ms`
      );
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  },

  /**
   * a chunk of a list (getAll): from a service of this process, or over REST
   * returns { status, value: [objects], meta? }
   */
  getChunk: async (serviceName, query, _ctx, options) => {
    const localService = Private.Config.local[serviceName];
    if (localService) {
      // convert query to mongo build filter: { filter, projection, limit, skip, sort }
      const rf = await RestApiUtils.buildFilterFromReq({ query }, null /* schema */, _ctx);
      if (rf.error) {
        return rf;
      }

      return await localService.getAll(rf.value, _ctx, options);
    }

    const config = { serviceName, method: 'GET', path: '', query, options };
    const r = await Private.restCall(config, _ctx);
    if (r.error) {
      return r;
    }

    return { status: 200, value: r.value.data, meta: r.value.meta };
  },

  /**
   * split the query of a list into its paging and the other params
   * queryParams: a query string, or null
   * returns { params, limit, skip, sort }
   *   params: [the other params], limit: how many objects are asked (Infinity: all), skip: from which position
   *   sort: the sort that is asked, then the id: so a chunk does not skip or repeat an object of the previous one
   * example: 'status=active&limit=100&sort=name'
   *   returns { params: ['status=active'], limit: 100, skip: 0, sort: 'name,id' }
   */
  splitQuery: (queryParams) => {
    // 1. the paging, and the other params, that stay as they are
    const params = [];
    const paging = {};
    const allParams = `${queryParams || ''}`.replace(/^\?/, '').split('&');
    for (const param of allParams) {
      const [key, ...value] = param.split('=');
      if (['limit', 'skip', 'sort'].includes(key)) {
        paging[key] = decodeURIComponent(value.join('='));
      } else if (param) {
        params.push(param);
      }
    }

    // 2. no limit, -1 or 0: all the objects
    const limit = Number(paging.limit || -1);

    // 3. the sort has the id at its end, when it is not already in it
    const sortFields = paging.sort ? paging.sort.split(',') : [];
    const hasID = sortFields.some((field) => field.replace(/^[-+]/, '') === 'id');
    const sort = hasID ? sortFields.join(',') : [...sortFields, 'id'].join(',');

    return { params, limit: limit > 0 ? limit : Infinity, skip: Number(paging.skip || 0), sort };
  },

  /**
   * rest call: tried again while it fails in a way that can pass (withRetries)
   * config: { serviceName, method, path, query?, body?, headers?, options?, repeatable? }
   * options: { readPreference? } the options of a read, sent in the service token: only a service can set them, and
   *   the called route gives them to its read (restValidation)
   * repeatable: true for a call that can be repeated other than a read or a put (a notification)
   * a service with several pods: the calls of a user go to the same one (AffinityUtils)
   */
  restCall: async (config, _ctx) => {
    // not logged: the affinity key (it can be a token) and the parameters of the local call (the same values as the
    // body and the headers, which are protected in the log)
    const logConfig = { ...config };
    delete logConfig.affinityKey;
    delete logConfig.localCall;
    if (config.isRead) {
      logConfig.body = `${config.body.ids.length} ids`; // there can be thousands of them
    }

    console.log(`\nRest api call: ${JSON.stringify(CommonUtils.protectData(logConfig), CommonUtils.stringifyList, 2)}`);

    let srvConfigUri = Private.Config.rest[config.serviceName];
    if (!srvConfigUri) {
      return {
        status: 400,
        error: { message: `No service ${config.serviceName}`, error: new Error(`No service ${config.serviceName}`) },
      };
    }

    config.method = config.method?.toUpperCase();

    return await Private.withRetries(config, () => Private.sendToPod(config, srvConfigUri, _ctx));
  },

  /**
   * the url of a call to a host of its service
   * example: 'http://localhost:8182/api/v1/classes/class1?projection=id,name'
   */
  getUri: (config, srvConfigUri, host) => {
    const protocol = srvConfigUri.protocol || 'https';
    const urlHost = AffinityUtils.getUrlHost(host);
    const query = config.method === 'GET' && config.query ? `?${config.query}` : '';
    return `${protocol}://${urlHost}:${srvConfigUri.port || 80}${srvConfigUri.path}${config.path}${query}`;
  },

  /**
   * one attempt of a rest call, to the pod of the user of the request (a user that is not known yet, like in the check
   * of its session: the pod of its token); a pod that was not reached is not used by the next attempt
   */
  sendToPod: async (config, srvConfigUri, _ctx) => {
    const affinityKey = _ctx.userID || config.affinityKey;
    const [host] = await AffinityUtils.getHosts(srvConfigUri.host, affinityKey);
    const srvUri = Private.getUri(config, srvConfigUri, host);
    console.log(`\nCurrent url to call: ${config.method} ${srvUri}`);

    const r = await Private.send(config, srvUri, _ctx);
    if (r.notReached) {
      AffinityUtils.setFailed(host);
    }

    return r;
  },

  /**
   * one attempt of a rest call, with its own service token
   * returns { status, value } or { status, error, notReached?, connectionClosed? } (see isRetried)
   */
  send: async (config, srvUri, _ctx) => {
    const time = CommonUtils.getStartTime();

    // service2service auth
    // the token is for this request only (method and url), for a short time, and only once (jti): a new one for each
    // attempt
    const s2sData = {
      _ctx, // original ctx
      method: config.method,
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
        timeout: Constants.Timeout,
        validateStatus: (status) => config.validateStatus /*for testing*/ ?? true /* dont throw exception*/,
      });

      console.log(
        `\nCalling ${config.method} ${srvUri} returned status: ${r.status}, body: ${
          CommonUtils.isDebug() ? JSON.stringify(r.data || '').slice(0, 2000) : '***'
        }. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // failed: a refused request (400), a conflict (409, e.g. a wrong current password) or an object that was ended (410,
      // e.g. a cancelled job) keeps the reason the service gave (its detail), which the caller sends to the user; so its
      // message never has the address of the service (that one is only in the error, for the log); the code of a refusal
      // is kept too (e.g. 'school-unavailable')
      if (r.status >= 300) {
        const failed = `Calling ${config.method} ${srvUri} failed with status ${r.status}`;
        let message = failed;
        if ([400, 409, 410].includes(r.status)) {
          message = r.data?.detail || Constants.Refused;
        }

        const error = { message, error: new Error(failed) };
        if (r.data?.code) {
          error.code = r.data.code;
        }

        return { status: r.status, error };
      }

      // success
      return { status: r.status, value: r.data };
    } catch (e) {
      console.log(
        `\nCalling ${config.method} ${srvUri} failed: ${e?.message}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // the service was not reached, or the connection closed before the answer (see isRetried)
      const code = e?.code || e?.cause?.code;
      const notReached = Private.NotReachedCodes.includes(code);
      const connectionClosed = Private.ConnectionClosedCodes.includes(code);
      return { status: 500, error: { message: e?.message, error: e?.message }, notReached, connectionClosed };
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
   * rest call validation for the s2s token of a request (its header x-s2s-token); its context (req._ctx) gets the
   * identity and the school of the token
   * returns { status, value: s2sData } or { status, error }; s2sData.options: the options of the read the calling
   * service asked (restCall)
   */
  restValidation: (req) => {
    const _ctx = req._ctx;

    // decode, the time, the same method and path
    const rs = Private.checkS2SToken(req, _ctx.reqMethod, _ctx.reqPath, _ctx);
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
    if (!req.headers?.['x-s2s-token']) {
      return false;
    }

    const rs = Private.checkS2SToken(req, req.method?.toUpperCase(), req.path, {});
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
      // in this process: tried again as a rest call would be (a notification whose handler failed, see isRetried)
      const params = Object.values(config.localCall.params || {});
      return await Private.withRetries(config, () => localService[config.localCall.fn](...params, _ctx));
    }

    return await Private.restCall(config, _ctx);
  },

  /**
   * get all: every object of the query, ChunkSize at a time (a list route gives at most that many at once)
   * queryParams: a query string, its limit and its skip are kept
   * options: { readPreference? } the options of the read (DbOpsUtils.getAll): passed to a local service, sent in the
   *   service token of a REST call
   * returns { status, value: [objects], meta? } or { status, error } (meta: the one of the first chunk of a REST call)
   */
  getAll: async (serviceName, queryParams, _ctx, options) => {
    const { params, limit, sort, ...query } = Private.splitQuery(queryParams);
    let { skip } = query;

    // 1. how the next chunk is found
    // sorted only by the id: it starts after the last id of the previous chunk, that is found directly in the index
    // another sort (or the query has its own condition on the id): it starts at a position (skip), and the database goes
    // through all the previous objects to find it: slow for a very large list
    const hasIDCondition = params.some((param) => /^!?id\b/.test(param));
    const isSortedByID = sort === 'id' && !hasIDCondition;

    let data = [];
    let meta = undefined;
    let lastID = null; // the last id that was read, only when it is sorted by the id
    while (data.length < limit) {
      // 2. read a chunk
      // example: 'projection=id' of 25000 students
      //   projection=id&limit=10000&skip=0&sort=id
      //   projection=id&id>string(s10000)&limit=10000&skip=0&sort=id
      //   projection=id&id>string(s20000)&limit=10000&skip=0&sort=id   5000 students: the last chunk
      const chunkSize = Math.min(Constants.ChunkSize, limit - data.length);
      const chunkParams = [...params];
      if (lastID) {
        // string(): an id that has only digits is not compared as a number
        chunkParams.push(`id>string(${encodeURIComponent(lastID)})`);
      }

      chunkParams.push(`limit=${chunkSize}`, `skip=${skip}`, `sort=${sort}`);
      const r = await Private.getChunk(serviceName, chunkParams.join('&'), _ctx, options);
      if (r.error) {
        return r;
      }
      data = data.concat(r.value);
      meta ??= r.meta;

      // 3. a chunk that is not full is the last one
      if (r.value.length < chunkSize) {
        break;
      }

      // 4. where the next chunk starts
      // (the last id is not known when the projection does not have the id: then it is found by its position too)
      lastID = isSortedByID ? r.value.at(-1).id : null;
      skip = lastID ? 0 : skip + chunkSize;
    }

    // the meta of the first chunk of a REST call ({ count, limit, skip, sort }), none from a local service
    return meta ? { status: 200, value: data, meta } : { status: 200, value: data };
  },

  /**
   * enum all: go through all the objects of a query, some of them each time (as DbOpsUtils.enumAll, for the objects of
   * another service)
   * queryParams: a query string without limit, skip and sort; its projection has the id
   * iterator: an empty object the first time, then the same one each time: { lastID } the last id that was read
   * options: { chunkSize?, readPreference? }
   * returns { status, value: [objects] } or { status, error }
   */
  enumAll: async (serviceName, queryParams, iterator, _ctx, options = null) => {
    // chunkSize: how many objects at a time (ChunkSize), fewer when they are large
    // readPreference: see getAll
    const { chunkSize = Constants.ChunkSize, ...readOptions } = options || {};

    // 1. the next objects, in the order of the id: the ones after the last id
    // example: projection=id,name&limit=100&sort=id&id>string(g100)
    const params = [queryParams, `limit=${chunkSize}`, 'sort=id'];
    if (iterator.lastID) {
      // string(): an id that has only digits is not compared as a number
      params.push(`id>string(${encodeURIComponent(iterator.lastID)})`);
    }

    const r = await Private.getChunk(serviceName, params.join('&'), _ctx, readOptions);
    if (r.error) {
      return r;
    }

    // 2. where the next ones start
    if (r.value.length) {
      iterator.lastID = r.value.at(-1).id;
    }

    // value: the next objects, empty when all of them were given
    //  example: 250 groups, with chunkSize 100: 100, 100, 50, then none
    return { status: 200, value: r.value };
  },

  /**
   * get all by ids: one internal call for IDsChunkSize ids, they are in its body (a url can have only a few of them)
   * for the references of an object that is saved, and for a work on many objects (a resync)
   * serviceName: the internal name of the service ('classes-internal')
   * projection: {id:1, name:1, ...}
   * options: { readPreference? } the options of the read (DbOpsUtils.getAllByIDs): passed to a local service, sent in
   *   the service token of a REST call
   * returns { status, value: [objects] } or { status, error }: an id that is not found has no object
   * example: 12000 ids are 3 calls, with 5000, 5000 and 2000 ids
   */
  getAllByIDs: async (serviceName, ids, projection, _ctx, options) => {
    const localService = Private.Config.local[serviceName];
    if (localService) {
      return await localService.getAllByIDs(ids, projection, _ctx, options);
    }

    const data = [];
    const chunks = CommonUtils.getChunks(ids, Constants.IDsChunkSize);
    for (const chunkIDs of chunks) {
      const body = { ids: chunkIDs, projection: projection || {} };
      const config = { serviceName, method: 'POST', path: '/get-by-ids', body, options, isRead: true };
      const r = await Private.restCall(config, _ctx);
      if (r.error) {
        return r;
      }
      r.value.data.forEach((obj) => data.push(obj));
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
   * objInfo: { name, ... } the body of the call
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
   * objInfo: { name, ... } the body of the call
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
      repeatable: true, // the handlers are idempotent: a notification that failed is delivered again (see isRetried)
    };
    return await Public.call(config, _ctx);
  },

  /**
   * resync: the resync service calls a service to update its objects as their references are now
   * the service answers before its work, and updates an inner job until the end of the work (JobsUtils); the resync
   * service reads this job
   * serviceName: the internal name of the service that is called ('students-internal')
   * resyncInfo: { job, referenceServiceName?, referenceIDs?, previousIDs? } (NotificationsUtils.getResyncSchema)
   * returns { status: 202, value: { id } } the inner job, or { status, error }
   * not tried again when it fails: the work may have started, its job tells it
   */
  resync: async (serviceName, resyncInfo, _ctx) => {
    const config = {
      serviceName,
      method: 'POST',
      path: '/resync',
      body: resyncInfo,
      localCall: { fn: 'resync', params: { resyncInfo } },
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
      affinityKey: objInfo.token, // the user is not known yet: its session always goes to the same pod
      localCall: { fn: 'validate', params: { objInfo } },
    };
    return await Public.call(config, _ctx);
  },
};

module.exports = { ...Public, Constants };
