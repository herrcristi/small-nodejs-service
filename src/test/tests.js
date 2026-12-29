/**
 * Tests are evaluated in order
 */

// core tests
require('../core/test/core.all.tests.js');

// the setup of the tests
require('./test/test-setup/test-setup.all.tests.js');
require('./test/config/config.settings.test.js');
require('./test/config/config.services.test.js');
require('./test/config/config.containers.test.js');

// services tests
require('./test/index/index.all.tests.js');
require('./test/web-server/web-server.all.tests.js');
require('./test/gateway/gateway.all.tests.js');

require('./test/users-auth/users-auth.all.tests.js');
require('./test/users/users.all.tests.js');
require('./test/schools/schools.all.tests.js');
require('./test/events/events.all.tests.js');
require('./test/jobs/jobs.all.tests.js');
require('./test/resync/resync.all.tests.js');
require('./test/cache/cache.all.tests.js');

require('./test/admins/admins.all.tests.js');
require('./test/students/students.all.tests.js');
require('./test/professors/professors.all.tests.js');
require('./test/classes/classes.all.tests.js');
require('./test/locations/locations.all.tests.js');
require('./test/groups/groups.all.tests.js');
require('./test/schedules/schedules.all.tests.js');
require('./test/roles/roles.permissions.test.js');

if (process.env.IS_TEST_DB) {
  require('./test/functional/functional.all.tests.js');
}
