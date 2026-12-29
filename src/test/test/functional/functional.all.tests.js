/**
 * Functional tests, with the database
 *
 * include them in order
 */
const TestsUtils = require('../../tests.utils.js');

describe('Functional', function () {
  before(async function () {
    // the services read through the cache, as when the service runs
    await TestsUtils.openCache();
  });

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  require('./functional.database.test.js');

  require('./functional.schools.test.js');

  require('./functional.events.test.js');

  require('./functional.jobs.test.js');

  require('./functional.users.test.js');

  require('./functional.classes.test.js');
  require('./functional.locations.test.js');
  require('./functional.groups.test.js');
  require('./functional.schedules.test.js');

  // the notifications that were lost: sent again, and the check of all the references
  require('./functional.resync.test.js');

  // the flows of the accounts: signup, invite, login, validate, logout, reset password, the routes of each role
  require('./functional.users-auth.test.js');

  // the cache with the change stream of the database
  require('./functional.cache.test.js');
});
