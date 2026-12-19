/**
 * Controllers tests
 *
 * include them in order
 */

// controller tests
require('./schools.controller.all.test.js');

// rest tests
require('./schools.rest.test.js');

// service tests
require('./schools.service.all.test.js');
require('./schools.setup.service.test.js');
require('./schools.delete.cleanup.test.js'); // the services with a collection for each school

// schema tests
require('./schools.service.schema.test.js');
