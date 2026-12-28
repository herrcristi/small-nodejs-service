/**
 * Jobs tests
 *
 * include them in order
 */

// controller tests
require('./jobs.controller.all.test.js');

// rest tests
require('./jobs.rest.test.js');

// database tests
require('./jobs.database.test.js');

// the rules of the jobs
require('./jobs.utils.test.js');

// service tests
require('./jobs.service.post.test.js');
require('./jobs.service.getAll.test.js');
require('./jobs.service.getOne.test.js');
require('./jobs.service.put.test.js');
require('./jobs.service.putState.test.js');
require('./jobs.service.notification.test.js');

// schema tests
require('./jobs.service.schema.test.js');
