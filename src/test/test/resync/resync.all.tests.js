/**
 * Resync tests
 *
 * include them in order
 */

// controller tests
require('./resync.controller.all.test.js');

// rest tests
require('./resync.rest.test.js');

// database tests
require('./resync.database.test.js');

// service tests
require('./resync.schools.service.test.js');
require('./resync.locks.service.test.js');
require('./resync.jobs.service.test.js');
require('./resync.targets.service.test.js');
require('./resync.notifications.service.test.js');
require('./resync.all.service.test.js');
require('./resync.queue.service.test.js');
require('./resync.service.test.js');

// the services that keep references: their resync
require('./resync.subscribers.test.js');
require('./resync.schools.test.js');
require('./resync.users.test.js');
require('./resync.users-auth.test.js');
require('./resync.classes.test.js');
require('./resync.locations.test.js');
require('./resync.groups.test.js');
require('./resync.schedules.test.js');
require('./resync.schedules.lists.test.js');
