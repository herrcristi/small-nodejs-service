/**
 * Error middleware
 *
 * the errors that are not answered by a controller (a body that is not JSON, a body that is too large, an exception in
 * a middleware): the same answer as the controllers give, a generic message for the status, the reason of a refused
 * request (400, detail), and the details only in debug mode (a server error never shows its cause)
 */

const RestMessagesUtils = require('../utils/rest-messages.utils.js');

const Private = {
  // the reasons of the errors of the body parser (err.type), for the user: the message of the parser is not sent (it
  // tells the library: 'Unexpected end of JSON input')
  BodyErrors: {
    'entity.parse.failed': 'Request body is not valid JSON',
    'entity.too.large': 'Request body is too large',
  },
  BodyErrorDefault: 'Request body can not be read', // another error of the body parser (an encoding, a charset, ...)
};

const Public = {
  /**
   * Error middleware
   * a body that is not JSON -> 400 { message: 'Request is not valid', detail: 'Request body is not valid JSON' }
   */
  middleware: async (err, req, res, next) => {
    // the status of the error, otherwise a server error
    const status = err?.status || err?.statusCode || 500;

    // an error of the body parser (a refused request, with a type): its own reason, with its status (400, 413, 415)
    if (status < 500 && typeof err?.type === 'string') {
      const reason = Private.BodyErrors[err.type] ?? Private.BodyErrorDefault;
      const message = await RestMessagesUtils.notValid({ message: reason, error: err }, req._ctx);
      return res.status(status).json(message);
    }

    const message = await RestMessagesUtils.statusError(status, err, req._ctx);
    return res.status(status).json(message);
  },
};

module.exports = { ...Public };
