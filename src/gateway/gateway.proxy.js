/**
 * Gateway proxy
 *
 * one port in front of the processes of an application (each one runs some of its services, at its own address): each
 * request goes to the process of its path, as it was sent, and its answer comes back as the process sent it
 *
 * GET /api/v1/classes/class1   ->  localhost:8182
 *   (routes: [{ path: '/api/v1/classes', host: 'localhost', port: 8182 }])
 * GET /api/internal_v1/classes ->  404 (no route: only the services call it, directly at the address of the process)
 *
 * a process with several pods: the requests of a user go to the same pod (AffinityUtils), so what it keeps in its memory
 * for the user is used again; when this pod does not answer, the request goes to the next one
 */
const http = require('http');
const { once } = require('events');
const { pipeline } = require('stream');
const express = require('express');

const AffinityUtils = require('../core/utils/affinity.utils.js');
const CommonUtils = require('../core/utils/common.utils.js');
const WebServerUtils = require('../core/web-server/web-server.utils.js');

const Private = {
  /**
   * the headers of a connection, not of the request: they are not sent further
   */
  HopByHopHeaders: [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'proxy-connection',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ],

  /**
   * the headers without the ones of the connection: { host, cookie, 'content-type', ... }
   */
  getHeaders: (headers) => {
    const sent = { ...headers };
    for (const name of Private.HopByHopHeaders) {
      delete sent[name];
    }

    return sent;
  },

  /**
   * the route of a path: the route whose path is the path or its start, as a whole part (case insensitive, as the
   * routes of express)
   * '/api/v1/classes/class1' -> { path: '/api/v1/classes', host: 'localhost', port: 8182 }
   * '/api/v1/classesx' -> undefined
   */
  findRoute: (routes, path) => {
    const lowerPath = path.toLowerCase();
    return routes.find((route) => {
      const routePath = route.path.toLowerCase();
      return lowerPath === routePath || lowerPath.startsWith(`${routePath}/`);
    });
  },

  /**
   * what the requests of a user have in common: the cookie of its session, or its address before the login
   * cookieName: the name of the cookie of the session ('SmallApp-token')
   * example: 'theme=dark; SmallApp-token=abc' -> 'abc'; no such cookie -> '203.0.113.7'
   */
  getAffinityKey: (req, cookieName) => {
    const start = `${cookieName}=`;
    const cookies = `${req.headers.cookie || ''}`.split(';').map((cookie) => cookie.trim());
    const cookie = cookies.find((item) => item.startsWith(start));
    return cookie?.slice(start.length) || req.ip;
  },

  /**
   * send a request to the process of its route, and its answer back: to the pod of the user, or to the next one when it
   * does not answer
   */
  forward: async (req, res, route, settings) => {
    const affinityKey = Private.getAffinityKey(req, settings.affinityCookie);
    const hosts = await AffinityUtils.getHosts(route.host, affinityKey);
    Private.sendToHost(req, res, route, hosts);
  },

  /**
   * send a request to the first of these hosts, and its answer back
   */
  sendToHost: (req, res, route, hosts) => {
    const [host, ...nextHosts] = hosts;

    // the headers as they were sent, with the address and the protocol of the client found by the gateway (with the
    // proxies it trusts, never as the client sent them): the process trusts the gateway only, so these are the ones it
    // sees (the protocol decides if a request is served, https.middleware)
    const headers = Private.getHeaders(req.headers);
    headers['x-forwarded-for'] = req.ip;
    headers['x-forwarded-proto'] = req.protocol;

    const options = { host, port: route.port, method: req.method, path: req.originalUrl, headers };
    const processReq = http.request(options, (processRes) => {
      res.writeHead(processRes.statusCode, Private.getHeaders(processRes.headers));

      // the answer; the process stopped while answering: the answer is cut (the client sees it failed)
      pipeline(processRes, res, (e) => {
        if (e) {
          console.log(
            `\nGateway: the answer of ${req.method} ${req.path} from ${host}:${route.port} failed: ${e.message}`
          );
        }
      });
    });

    // the process does not answer (it stopped): the next pod when nothing was sent to this one, otherwise 502 (an answer
    // that started is ended by its pipeline, above)
    let isConnected = false;
    processReq.on('error', (e) => {
      console.log(`\nGateway: ${req.method} ${req.path} to ${host}:${route.port} failed: ${e.message}`);
      if (!isConnected && nextHosts.length) {
        AffinityUtils.setFailed(host);
        Private.sendToHost(req, res, route, nextHosts);
        return;
      }

      if (!res.headersSent) {
        res.sendStatus(502);
      }
    });

    // the body of the request, only when the process is reached (so it can still be sent to the next pod); the client
    // stopped sending it: the request to the process is stopped too
    const sendBody = () => {
      isConnected = true;
      pipeline(req, processReq, () => {});
    };
    processReq.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', sendBody);
      } else {
        sendBody(); // a connection that is open already
      }
    });
  },
};

const Public = {
  /**
   * init the gateway: it listens on the port, and sends each request to the process of its route
   * routes: [{ path: '/api/v1/classes', host: 'localhost', port: 8182 }]; the paths of no route are not found (404)
   * settings: { trustProxy, affinityCookie }: trustProxy the proxies in front of the gateway, as for the web server
   *   (core/web-server/web-server.utils); affinityCookie the name of the cookie of a session: its requests go to the
   *   same pod of a process with several ones
   * returns { app, server } when it listens
   */
  init: async (port, routes, settings = {}) => {
    console.log(`\nInit gateway on port ${port}: ${JSON.stringify(routes)}`);

    const app = express();
    app.disable('x-powered-by');

    // the proxies in front of the gateway: req.ip is then the client (from x-forwarded-for)
    app.set('trust proxy', WebServerUtils.getTrustProxy(settings.trustProxy));

    // a path of no route: not found, as a web server answers a path it does not have (the default of express)
    app.use(async (req, res, next) => {
      const route = Private.findRoute(routes, req.path);
      if (!route) {
        return next();
      }

      await Private.forward(req, res, route, settings);
    });

    // a request that can not be sent: only the status is answered (the default of express sends the stack of the error)
    app.use((err, req, res, next) => {
      console.log(`\nGateway: ${req.method} ${req.path} failed. Error: ${CommonUtils.getLogError(err)}`);
      res.sendStatus(500);
    });

    const server = app.listen(port);
    await once(server, 'listening');
    console.log(`\nGateway listening on port ${port}`);

    return { app, server };
  },
};

module.exports = { ...Public };
