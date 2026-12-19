/**
 * HTTPS enforcement middleware (production): a request of a client that came over http is not served
 * - a read (GET, HEAD) is redirected to the same path over https, at the host of the api (its url, given by the
 *   application: never the Host header of the request, which the client chooses)
 * - a change is refused (400): its body was sent over http already
 * the protocol of the client is known from the proxies the api trusts (req.secure: the x-forwarded-proto of a trusted
 * proxy, 'trust proxy' of the web server), never from a header as the client sent it; a call of another service (a valid
 * service token) is served: the services call each other inside their network, on http
 *
 * GET http://api.example.test/api/v1/schools?limit=20  -> 301 https://api.example.test/api/v1/schools?limit=20
 * POST http://api.example.test/api/v1/users-auth/login -> 400 'Request must use HTTPS'
 */
const RestCommsUtils = require('../utils/rest-communications.utils.js');
const RestMessagesUtils = require('../utils/rest-messages.utils.js');

const Private = {
  // the host of the api: the target of the redirects ('api.example.test'), none until init
  Host: '',

  // the requests that do not change data: they are redirected
  ReadMethods: ['GET', 'HEAD'],
};

const Public = {
  /**
   * the url of the api (the settings of the application): 'https://api.example.test' -> the host 'api.example.test'; a
   * url that is not valid leaves no host (a read is then refused, as a change)
   */
  init: (apiUrl) => {
    Private.Host = URL.canParse(apiUrl) ? new URL(apiUrl).host : '';
  },

  /**
   * HTTPS enforcement middleware
   */
  middleware: async (req, res, next) => {
    // https, or a call of another service
    if (req.secure || RestCommsUtils.isS2SRequest(req)) {
      return next();
    }

    // a read: the same path over https
    if (Private.ReadMethods.includes(req.method) && Private.Host) {
      return res.redirect(301, `https://${Private.Host}${req.originalUrl}`);
    }

    // a change: refused
    const msg = 'Request must use HTTPS';
    console.log(`\nRequest refused: ${msg} (${req.method} ${req.path})`);
    const message = await RestMessagesUtils.notValid({ message: msg, error: new Error(msg) }, req._ctx);
    return res.status(400).json(message);
  },
};

module.exports = { ...Public };
