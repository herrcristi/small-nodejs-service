/**
 * Controllers tests
 *
 * include them in order
 */

// controller tests
require('./users.controller.all.test.js');

// rest tests
require('./users.rest.test.js');

// service tests
require('./users.service.all.test.js');

// schema tests
require('./users.service.schema.test.js');
require('./users.agreements.service.test.js');
