const _ = require('lodash');
const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');
const Joi = require('joi');

const ReferencesUtils = require('../../utils/base-service.references.utils.js');
const NotificationsUtils = require('../../utils/base-service.notifications.utils.js');
const DbOpsUtils = require('../../utils/db-ops.utils.js');

describe('Base Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const config = {
    serviceName: 'service',
    collection: 'collection',
    references: [{ fieldName: 'target', service: { getAllByIDs: () => {} }, projection: null /*default*/ }],
    fillReferences: true,
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    config.fillReferences = true;
    sinon.restore();
  });

  after(async function () {});

  /**
   * getNotificationSchema with success
   */
  it('should call getNotificationSchema with success', async () => {
    const notification = {
      serviceName: 'service',
      added: [
        {
          id: 'id4',
          name: 'name4',
          target: [
            {
              id: 'targetID4',
            },
          ],
        },
      ],
    };

    // call
    let schema = NotificationsUtils.getNotificationSchema();
    let res = schema.validate(notification);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.error).to.not.exist;
  }).timeout(10000);

  /**
   * getNotificationSchema not valid schema
   */
  it('should call getNotificationSchema and validate with not valid data - no service name', async () => {
    const notification = {
      //serviceName: 'service',
      added: [
        {
          id: 'id4',
          name: 'name4',
          target: [
            {
              id: 'targetID4',
            },
          ],
        },
      ],
    };

    // call
    let schema = NotificationsUtils.getNotificationSchema();
    let res = schema.validate(notification);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.error.details[0].message).to.include('"serviceName" is required');
  }).timeout(10000);

  /**
   * getNotificationSchema not valid
   */
  it('should call getNotificationSchema with not valid data - no id', async () => {
    const notification = {
      serviceName: 'service',
      added: [
        {
          //id: 'id4',
          name: 'name4',
          target: [
            {
              id: 'targetID4',
            },
          ],
        },
      ],
    };

    // call
    let schema = NotificationsUtils.getNotificationSchema();
    let res = schema.validate(notification);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.error.details[0].message).to.include('"added[0].id" is required');
  }).timeout(10000);

  /**
   * a type of the service that notifies (the users: roleRemoved) is allowed, as a list of objects with an id; a key that
   * is not a type name, or a type that is not a list of objects, is refused
   */
  it('should call getNotificationSchema with not valid data - no extra', async () => {
    const schema = NotificationsUtils.getNotificationSchema();

    // a type of the service: allowed
    let res = schema.validate({ serviceName: 'users', roleRemoved: [{ id: 'U1', schools: [{ id: 'A' }] }] });
    chai.expect(res.error).to.equal(undefined);

    // not a type name: refused
    res = schema.validate({ serviceName: 'service', Extra: [{ id: 'id4' }] });
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    chai.expect(res.error.details[0].message).to.include('"Extra" is not allowed');

    // not a list of objects with an id: refused
    res = schema.validate({ serviceName: 'service', extra: 5 });
    chai.expect(res.error.details[0].message).to.include('"extra" must be an array');
    res = schema.validate({ serviceName: 'service', extra: [{ name: 'no id' }] });
    chai.expect(res.error.details[0].message).to.include('"extra[0].id" is required');
  }).timeout(10000);
});
