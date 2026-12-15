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
    fillReferences: false,
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    delete config.subscribers;
    sinon.restore();
  });

  after(async function () {});

  /**
   * raiseNotification with success
   */
  it('should call raiseNotification with success', async () => {
    const objs = [
      {
        id: 'id4',
        name: 'name4',
        target: [
          {
            id: 'targetID4',
          },
        ],
      },
    ];

    let fnNotificationSuccess = false;
    config.subscribers = [
      {
        callback: sinon.stub().callsFake((notification) => {
          console.log(`\nSubscriber callback called with ${JSON.stringify(notification, null, 2)}\n`);
          chai.expect(notification).to.deep.equal({
            serviceName: 'service',
            added: [
              {
                id: 'id4',
              },
            ],
          });

          fnNotificationSuccess = true;
        }),
        projection: { id: 1 },
      },
    ];

    // call
    let res = await NotificationsUtils.raiseNotification(
      config,
      NotificationsUtils.Constants.Notification.Added,
      objs,
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(fnNotificationSuccess).to.equal(true);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: true,
    });
  }).timeout(10000);

  /**
   * raiseNotification with no subscribers
   */
  it('should call raiseNotification with no subscribers', async () => {
    const objs = [
      {
        id: 'id4',
        name: 'name4',
        target: [
          {
            id: 'targetID4',
          },
        ],
      },
    ];

    // call
    let res = await NotificationsUtils.raiseNotification(
      config,
      NotificationsUtils.Constants.Notification.Added,
      objs,
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: true,
    });
  }).timeout(10000);

  /**
   * raiseNotification with success and default projection
   */
  it('should call raiseNotification with success and default projection', async () => {
    const objs = [
      {
        id: 'id4',
        name: 'name4',
        target: [
          {
            id: 'targetID4',
          },
        ],
      },
    ];

    let fnNotificationSuccess = false;
    config.subscribers = [
      {
        callback: sinon.stub().callsFake((notification) => {
          console.log(`\nSubscriber callback called with ${JSON.stringify(notification, null, 2)}\n`);
          chai.expect(notification).to.deep.equal({
            serviceName: 'service',
            added: [
              {
                id: 'id4',
                name: 'name4',
              },
            ],
          });

          fnNotificationSuccess = true;
        }),
      },
    ];

    // call
    let res = await NotificationsUtils.raiseNotification(
      config,
      NotificationsUtils.Constants.Notification.Added,
      objs,
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(fnNotificationSuccess).to.equal(true);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: true,
    });
  }).timeout(10000);

  /**
   * raiseNotification with success and no callback
   */
  it('should call raiseNotification with success and no callback', async () => {
    const objs = [
      {
        id: 'id4',
        name: 'name4',
        target: [
          {
            id: 'targetID4',
          },
        ],
      },
    ];

    config.subscribers = [{}];

    // call
    let res = await NotificationsUtils.raiseNotification(
      config,
      NotificationsUtils.Constants.Notification.Added,
      objs,
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: true,
    });
  }).timeout(10000);

  /**
   * raiseNotification with exception
   */
  it('should call raiseNotification with exception', async () => {
    const objs = [
      {
        id: 'id4',
        name: 'name4',
        target: [
          {
            id: 'targetID4',
          },
        ],
      },
    ];

    config.subscribers = [
      {
        callback: sinon.stub().callsFake((notification) => {
          throw new Error('Test error');
        }),
      },
    ];

    // call
    let res = await NotificationsUtils.raiseNotification(
      config,
      NotificationsUtils.Constants.Notification.Added,
      objs,
      _ctx
    );
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    // even if callback failes the functions still succeeds
    chai.expect(config.subscribers[0].callback.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: true,
    });
  }).timeout(10000);

  /**
   * a delivery that still failed (after its retries): logged with the type and the objects, so it can be done again;
   * the next subscribers are still notified
   */
  it('should log a notification that could not be delivered', async () => {
    // stub
    const stubLog = sinon.spy(console, 'log');
    const failing = sinon.stub().resolves({ status: 500, error: { message: 'Failed to update' } });
    const next = sinon.stub().resolves({ status: 200, value: [] });
    const config = { serviceName: 'classes', subscribers: [{ callback: failing }, { callback: next }] };

    // call
    const res = await NotificationsUtils.raiseNotification(
      config,
      'removed',
      [{ id: 'class1' }, { id: 'class2' }],
      _ctx
    );

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(next.callCount).to.equal(1);
    const logged = stubLog.args.map((args) => args[0]).filter((line) => `${line}`.includes('Failed to deliver'));
    chai
      .expect(logged)
      .to.deep.equal(['\nclasses: Failed to deliver the notification removed of class1, class2: 500 Failed to update']);
  }).timeout(10000);
});
