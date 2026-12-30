/**
 * Controllers tests
 *
 * include them in order
 */

// controller tests
require('./students.controller.all.test.js');

// rest tests
require('./students.rest.test.js');

// service tests
require('./students.service.all.test.js');
require('./students.references.service.resync.test.js');

// schema tests
require('./students.service.schema.test.js');
