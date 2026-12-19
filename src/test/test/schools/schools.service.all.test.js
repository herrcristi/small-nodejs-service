/**
 * Schools service tests
 *
 * include them in order
 */
require('./schools.service.getAllForReq.test.js');
require('./schools.service.getAll.test.js');
require('./schools.service.getAllCount.test.js');
require('./schools.service.getAllByIDs.test.js');
require('./schools.service.getOne.test.js');
require('./schools.service.post.test.js');
require('./schools.service.delete.test.js');
require('./schools.service.put.test.js');
require('./schools.service.patch.test.js');
require('./schools.service.disable.test.js'); // the disable of the own school (the current password)
require('./schools.service.activate.test.js');
require('./schools.service.settings.test.js');
require('./schools.service.notification.test.js');
require('./schools.service.translate.test.js');
