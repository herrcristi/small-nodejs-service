const sinon = require('sinon');
const chai = require('chai');

const NotificationsUtils = require('../../../core/utils/base-service.notifications.utils.js');
const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');
const ResyncRest = require('../../../services/rest/resync.rest.js');

describe('Resync Rest', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const fail = { status: 503, error: { message: 'Busy' } };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a failed notification: only the ids of its objects are sent, of every type of the notification, with the previous
   * id and the schools of a user
   */
  it('should send only the ids of a failed notification', async () => {
    const stub = sinon.stub(RestCommsUtils, 'post').resolves({ status: 201, value: 3 });
    const notification = {
      serviceName: 'users',
      modified: [{ id: 'jane', name: 'Jane', email: 'jane@testdomain.test', schools: [{ id: 'A' }, { id: 'B' }] }],
      roleRemoved: [{ id: 'john', name: 'John', schools: [{ id: 'A', roles: ['student'] }] }],
      removed: [{ id: 'mary', previousID: 'mary1' }],
    };

    // call
    const res = await ResyncRest.post([{ subscriber: 'students', notification }], _ctx);

    // check
    chai.expect(res).to.deep.equal({ status: 201, value: true });
    const objInfo = {
      serviceName: 'users',
      targetServiceName: 'students',
      objs: [
        { id: 'jane', schoolsIDs: ['A', 'B'] },
        { id: 'john', schoolsIDs: ['A'] },
        { id: 'mary', previousID: 'mary1' },
      ],
    };
    chai.expect(stub.args).to.deep.equal([['resync-internal', objInfo, _ctx]]);
  }).timeout(10000);

  /**
   * one call for each subscriber, except the cache of the process (no name) and the resync service itself; a save that
   * fails, or throws, does not stop the next ones and never throws
   */
  it('should save the failed notification of each subscriber', async () => {
    const stub = sinon.stub(RestCommsUtils, 'post').resolves({ status: 201, value: 1 });
    stub.onFirstCall().resolves(fail);
    stub.onSecondCall().rejects(new Error('Stopped'));
    const notification = { serviceName: 'schools', removed: [{ id: 'A' }] };
    const names = [undefined, 'users', 'students', 'resync', 'jobs'];

    // call
    const failed = names.map((subscriber) => ({ subscriber, notification }));
    const res = await ResyncRest.post(failed, _ctx);

    // check
    chai.expect(res).to.deep.equal(fail);
    chai.expect(stub.args.map(([, objInfo]) => objInfo.targetServiceName)).to.deep.equal(['users', 'students', 'jobs']);
  }).timeout(10000);

  /**
   * the wrapper of each service gives the subscribers that did not get its notification to the resync service; nothing
   * is saved when all of them got it
   */
  it('should be called by the services whose notification failed', async () => {
    const names = ['schools', 'users', 'users-auth', 'admins', 'students', 'professors', 'classes', 'locations'];
    for (const name of [...names, 'groups', 'schedules', 'events']) {
      const rest = require(`../../../services/rest/${name}.rest.js`);
      const failed = [{ subscriber: 'students', notification: { serviceName: name, modified: [{ id: 'id1' }] } }];
      const r = { ...fail, failed };
      const stubRaise = sinon.stub(NotificationsUtils, 'raiseNotification').resolves(r);
      const stubPost = sinon.stub(ResyncRest, 'post').resolves({ status: 201, value: true });
      // the schools, the classes and the groups
      sinon.stub(ResyncRest, 'startResync').resolves(fail);

      chai.expect(await rest.raiseNotification('modified', [{ id: 'id1' }], _ctx), name).to.equal(r);
      chai.expect(stubRaise.firstCall.args[0].serviceName).to.equal(name);
      chai.expect(stubPost.args, name).to.deep.equal([[failed, _ctx]]);

      stubRaise.resolves({ status: 200, value: true });
      await rest.raiseNotification('modified', [{ id: 'id1' }], _ctx);
      chai.expect(stubPost.callCount, name).to.equal(1);
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * a change that is not notified: the resync service is asked to call each subscriber; the ones that it does not call
   * are in the value (a cache, the resync service); a call that fails, or throws, is an error, and the next subscribers
   * are not asked
   */
  it('should start the resync of the subscribers', async () => {
    const stub = sinon.stub(RestCommsUtils, 'post').resolves({ status: 201, value: 1 });
    const names = ['students', 'professors', 'groups', 'schedules', undefined, 'resync'];
    const subscribers = names.map((serviceName) => ({ serviceName, projection: { id: 1 } }));

    // call
    const start = () => ResyncRest.startResync('classes', subscribers, [{ id: 'math', name: 'Mathematics' }], _ctx);
    const res = await start();

    // check: only the id is sent
    chai.expect(res).to.deep.equal({ status: 201, value: subscribers.slice(4) });
    chai.expect(stub.args.map(([, { targetServiceName }]) => targetServiceName)).to.deep.equal(names.slice(0, 4));
    const objInfo = { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] };
    chai.expect(stub.firstCall.args).to.deep.equal(['resync-internal', objInfo, _ctx]);

    // case: the second call fails
    stub.resetHistory();
    stub.onSecondCall().resolves(fail);
    chai.expect(await start()).to.deep.equal(fail);
    chai.expect(stub.callCount).to.equal(2);

    // case: the first call throws
    stub.reset();
    stub.rejects(new Error('Stopped'));
    const rThrown = await start();
    chai.expect([rThrown.status, rThrown.error.message, stub.callCount]).to.deep.equal([500, 'Stopped', 1]);
  }).timeout(10000);

  /**
   * a changed or deleted class, and more than 100 schedules changed together, are given to the resync service; a new
   * class, 100 schedules, and the subscribers that the resync service does not call are notified; all of them when it
   * can not be called
   */
  it('should resync the changes that very many objects can reference', async () => {
    const getObjs = (count) => Array.from({ length: count }, (_, i) => ({ id: `id${i}` }));
    const cases = [
      { name: 'classes', type: 'modified', objs: getObjs(1), isResync: true },
      { name: 'classes', type: 'removed', objs: getObjs(1), isResync: true },
      { name: 'classes', type: 'added', objs: getObjs(1), isResync: false },
      { name: 'schedules', type: 'modified', objs: getObjs(101), isResync: true },
      { name: 'schedules', type: 'modified', objs: getObjs(100), isResync: false },
    ];
    for (const { name, type, objs, isResync } of cases) {
      const label = `${name} ${type} ${objs.length}`;
      const rest = require(`../../../services/rest/${name}.rest.js`);
      const notCalled = [{ serviceName: 'cache' }];
      const stubStart = sinon.stub(ResyncRest, 'startResync').resolves({ status: 201, value: notCalled });
      const stubRaise = sinon.stub(NotificationsUtils, 'raiseNotification').resolves({ status: 200, value: true });

      // call
      chai.expect((await rest.raiseNotification(type, objs, _ctx)).status, label).to.equal(200);

      // check
      const [config, notificationType, notifiedObjs] = stubRaise.firstCall.args;
      chai.expect([config.serviceName, notificationType, notifiedObjs], label).to.deep.equal([name, type, objs]);
      chai.expect(stubStart.callCount, label).to.equal(isResync ? 1 : 0);
      chai.expect(config.subscribers === notCalled, label).to.equal(isResync);
      if (isResync) {
        const [serviceName, , resyncObjs] = stubStart.firstCall.args;
        chai.expect([serviceName, resyncObjs], label).to.deep.equal([name, objs]);
      }

      // the resync service can not be called: the same subscribers as the ones that it was asked to call
      stubStart.resolves(fail);
      await rest.raiseNotification(type, objs, _ctx);
      if (isResync) {
        const [{ subscribers }] = stubRaise.lastCall.args;
        chai.expect(subscribers, label).to.equal(stubStart.lastCall.args[1]);
      }
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * a new, changed or deleted group: its students are given to the resync service, they can be very many, and the
   * schedules are notified; when the resync service does not call the students service, it is notified too
   */
  it('should resync the students of a changed group', async () => {
    // stub: a wrapper of its own, so its subscribers do not stay for the other tests
    const wrapperPath = require.resolve('../../../services/rest/groups.rest.js');
    const wrapper = require.cache[wrapperPath];
    delete require.cache[wrapperPath];
    const GroupsRest = require('../../../services/rest/groups.rest.js');
    require.cache[wrapperPath] = wrapper;
    const students = { serviceName: 'students', projection: { id: 1 } };
    const schedules = { serviceName: 'schedules', projection: { id: 1 } };
    await GroupsRest.subscribe(students);
    await GroupsRest.subscribe(schedules);
    const stubRaise = sinon.stub(NotificationsUtils, 'raiseNotification').resolves({ status: 200, value: true });
    const stubStart = sinon.stub(ResyncRest, 'startResync').resolves({ status: 201, value: [] });

    const chess = { id: 'chess' };
    for (const type of ['added', 'modified', 'removed']) {
      await GroupsRest.raiseNotification(type, [chess], _ctx);
      chai.expect(stubStart.lastCall.args, type).to.deep.equal(['groups', [students], [chess], _ctx]);
      const config = { serviceName: 'groups', subscribers: [schedules] };
      chai.expect(stubRaise.lastCall.args, type).to.deep.equal([config, type, [chess], _ctx]);
    }

    // the resync service can not be called
    stubStart.resolves(fail);
    await GroupsRest.raiseNotification('modified', [chess], _ctx);
    chai.expect(stubRaise.lastCall.args[0].subscribers).to.deep.equal([students, schedules]);
  }).timeout(10000);

  /**
   * the internal calls
   */
  it('should call the internal routes', async () => {
    const stub = sinon.stub(RestCommsUtils, 'notification').resolves({ status: 200, value: true });
    await ResyncRest.notification({ serviceName: 'schools' }, _ctx);
    chai.expect(stub.args).to.deep.equal([['resync-internal', { serviceName: 'schools' }, _ctx]]);

    // the calls of the resync service to the other ones: they answer before the work
    const stubResync = sinon.stub(RestCommsUtils, 'resync').resolves({ status: 202, value: { id: 'J1' } });
    const resyncInfo = {
      job: { id: 'J1', tenantID: 'school1' },
      referenceServiceName: 'classes',
      referenceIDs: ['math'],
    };
    const names = ['users', 'users-auth', 'admins', 'students', 'professors', 'groups', 'schedules'];
    for (const name of [...names, 'schools', 'classes', 'locations', 'events', 'jobs']) {
      const rest = require(`../../../services/rest/${name}.rest.js`);
      await rest.resync(resyncInfo, _ctx);
      chai.expect(stubResync.lastCall.args).to.deep.equal([`${name}-internal`, resyncInfo, _ctx]);
    }

    // the reads of the referenced objects: the ids are in the body of an internal route
    const stubByIDs = sinon.stub(RestCommsUtils, 'getAllByIDs').resolves({ status: 200, value: [] });
    const publicNames = ['schools', 'admins', 'students', 'professors', 'classes', 'locations', 'groups', 'schedules'];
    for (const name of ['users', 'events', ...publicNames]) {
      const rest = require(`../../../services/rest/${name}.rest.js`);
      const options = { readPreference: 'primary' };
      await rest.getAllByIDs(['id1'], { id: 1 }, _ctx, options);
      chai.expect(stubByIDs.lastCall.args).to.deep.equal([`${name}-internal`, ['id1'], { id: 1 }, _ctx, options]);
    }
  }).timeout(10000);

  /**
   * a changed school: the users service is not notified, the resync service is asked to call it at once; the others are
   * notified as always
   */
  it('should resync the users of a changed school', async () => {
    const SchoolsRest = require('../../../services/rest/schools.rest.js');
    const stubPost = sinon.stub(RestCommsUtils, 'post').resolves({ status: 201, value: 1 });
    const stubRaise = sinon.stub(NotificationsUtils, 'raiseNotification').resolves({ status: 200, value: true });
    const getNotified = () => stubRaise.lastCall.args[0].subscribers.map((subscriber) => subscriber.serviceName);

    // call
    const school = { id: 'A', name: 'South', status: 'active' };
    await SchoolsRest.raiseNotification('modified', [school], _ctx);
    const objInfo = { serviceName: 'schools', targetServiceName: 'users', objs: [{ id: 'A' }] };
    chai.expect(stubPost.args).to.deep.equal([['resync-internal', objInfo, _ctx]]);
    chai.expect(getNotified()).to.include('jobs').and.not.include('users');

    // a new school, a deleted one: all of them are notified
    stubPost.resetHistory();
    for (const notificationType of ['added', 'removed']) {
      await SchoolsRest.raiseNotification(notificationType, [school], _ctx);
      chai.expect(getNotified(), notificationType).to.include.members(['users', 'jobs']);
    }
    chai.expect(stubPost.callCount).to.equal(0);

    // the resync service fails, or throws: the users service is notified, as the others
    for (const answer of [async () => fail, async () => Promise.reject(new Error('Stopped'))]) {
      stubPost.callsFake(answer);
      const r = await SchoolsRest.raiseNotification('modified', [school], _ctx);
      chai.expect(r).to.deep.equal({ status: 200, value: true });
      chai.expect(getNotified()).to.include.members(['users', 'jobs']);
    }
  }).timeout(10000);
});
