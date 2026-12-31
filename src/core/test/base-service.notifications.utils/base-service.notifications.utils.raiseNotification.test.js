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
    // it does not throw: the failure is returned, with who did not get what
    chai.expect(config.subscribers[0].callback.callCount).to.equal(1);
    chai.expect([res.status, res.error.message]).to.deep.equal([500, 'Test error']);
    const notification = { serviceName: 'service', added: [{ id: 'id4', name: 'name4' }] };
    chai.expect(res.failed).to.deep.equal([{ subscriber: undefined, notification }]);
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
    const subscribers = [
      { serviceName: 'students', callback: failing },
      { serviceName: 'groups', callback: next },
    ];
    const config = { serviceName: 'classes', subscribers };

    // call
    const res = await NotificationsUtils.raiseNotification(
      config,
      'removed',
      [{ id: 'class1' }, { id: 'class2' }],
      _ctx
    );

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(next.callCount).to.equal(1);
    const logged = stubLog.args.map((args) => args[0]).filter((line) => `${line}`.includes('Failed to deliver'));
    chai
      .expect(logged)
      .to.deep.equal([
        '\nclasses: Failed to deliver the notification removed of ["class1","class2"] to students: 500 Failed to update',
      ]);
  }).timeout(10000);

  /**
   * the subscribers that failed (an answer with an error, or an exception) are returned, each one with its notification
   * as it was sent (only the fields of the projection), with the first error; the ones that got it are not
   */
  it('should return the subscribers that failed', async () => {
    // stub
    const fail = { status: 503, error: { message: 'Busy' } };
    const projection = { id: 1 };
    const subscribers = [
      { serviceName: 'students', callback: sinon.stub().resolves(fail), projection },
      { serviceName: 'groups', callback: sinon.stub().resolves({ status: 200, value: true }), projection },
      { serviceName: 'schedules', callback: sinon.stub().rejects(new Error('Stopped')), projection },
    ];
    const config = { serviceName: 'classes', subscribers };

    // call
    const res = await NotificationsUtils.raiseNotification(config, 'modified', [{ id: 'math', name: 'Math' }], _ctx);

    // check
    const notification = { serviceName: 'classes', modified: [{ id: 'math' }] };
    chai.expect(res).to.deep.equal({
      ...fail,
      failed: [
        { subscriber: 'students', notification },
        { subscriber: 'schedules', notification },
      ],
    });
  }).timeout(10000);

  /**
   * many objects, or large ones: several notifications, one after another; only the ones that failed are returned
   */
  it('should raise many or large objects in several notifications', async () => {
    const { Modified } = NotificationsUtils.Constants.Notification;
    const callback = sinon.stub().resolves({ status: 200, value: true });
    config.subscribers = [{ serviceName: 'students', callback, projection: { id: 1, name: 1 } }];
    const raise = async (objs) => {
      callback.resetHistory();
      const res = await NotificationsUtils.raiseNotification(config, Modified, objs, _ctx);
      return [res, callback.args.map(([notification]) => notification.modified.length)];
    };

    // 2500 objects: 1000 at a time
    const many = Array.from({ length: 2500 }, (value, index) => ({ id: `id${index}` }));
    let [res, counts] = await raise(many);
    chai.expect(res.status).to.equal(200);
    chai.expect(counts).to.deep.equal([1000, 1000, 500]);
    chai.expect(callback.args.flatMap(([notification]) => notification.modified)).to.deep.equal(many);

    // 3 MB, 3 MB, 5 MB, small, small: not more than 4 MB together, a larger one is alone
    const large = [3, 3, 5, 0, 0].map((size, index) => ({ id: `id${index}`, name: 'a'.repeat(size * 1000 * 1000) }));
    [, counts] = await raise(large);
    chai.expect(counts).to.deep.equal([1, 1, 1, 2]);

    // the second notification fails: the third one is still sent
    const fail = { status: 400, error: { message: 'Failed' } };
    callback.onSecondCall().resolves(fail);
    [res, counts] = await raise(many);
    chai.expect(counts).to.deep.equal([1000, 1000, 500]);
    chai.expect(res.error).to.deep.equal(fail.error);
    chai.expect(res.failed.map(({ subscriber }) => subscriber)).to.deep.equal(['students']);
    chai.expect(res.failed[0].notification.modified).to.deep.equal(many.slice(1000, 2000));
  }).timeout(10000);
});
