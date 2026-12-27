const chai = require('chai');
const sinon = require('sinon');

const CacheDatabase = require('../../../services/cache/cache.database.js');
const CacheService = require('../../../services/cache/cache.service.js');

/**
 * the change stream is a stub: its handlers (onOpen, onChange, onLost) are called by the tests, as the stream does; the
 * stream of a real database is in functional.cache.test.js
 */
describe('Cache Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  let stream = null; // the handlers of the change stream

  // jane, a student of school1, as her record is in the database
  const jane = {
    _id: 'database-jane',
    id: 'jane',
    user: { id: 'jane', name: 'Jane Smith', email: 'jane.smith@testdomain.test' },
    groups: [{ id: 'group1', name: 'A' }],
    createdTimestamp: '2026-10-01T08:00:00.000Z',
    modifiedCount: 3,
  };
  const janeFields = { ...jane };
  delete janeFields._id;

  /**
   * the objects of a service that the cache gives
   */
  const get = async (serviceName, ids, projection, ctx = _ctx) => {
    const r = await CacheService.getAllByIDs(serviceName, { ids, projection }, ctx);
    chai.expect(r.status).to.equal(200);
    return r.value.objects;
  };

  /**
   * a change of the record of jane from the change stream
   */
  const changeOfJane = (operationType, fullDocument) => ({
    operationType,
    ns: { coll: 'students_school1' },
    documentKey: { _id: jane._id },
    fullDocument,
  });

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(CacheDatabase, 'followChanges').callsFake((handlers) => (stream = handlers));
    await CacheService.init();
    stream.onOpen();
  });

  afterEach(async function () {
    stream.onLost(); // closed, as at the start of the tests
    sinon.restore();
    delete process.env.SMALL_API_CACHE_LIMITS;
  });

  after(async function () {});

  /**
   * an object read by a service is cached and given with the projection of each read, without the id of the database
   */
  it('should cache and give the objects of a service', async () => {
    // call
    const res = await CacheService.put('students', { objects: [jane] }, _ctx);

    // check: all its fields, some of them, or without some of them; john is not cached
    chai.expect(res).to.deep.equal({ status: 200, value: 1 });
    chai.expect(await get('students', ['jane', 'john'])).to.deep.equal([janeFields]);
    chai
      .expect(await get('students', ['jane'], { _id: 0, id: 1, 'groups.id': 1 }))
      .to.deep.equal([{ id: 'jane', groups: [{ id: 'group1' }] }]);
    const [withoutUser] = await get('students', ['jane'], { user: 0 });
    chai.expect(withoutUser.user).to.equal(undefined);
    chai.expect(withoutUser.groups).to.deep.equal(jane.groups);

    // check: each reader has its own object
    const [first] = await get('students', ['jane']);
    first.groups.push({ id: 'group2' });
    chai.expect(await get('students', ['jane'])).to.deep.equal([janeFields]);
  }).timeout(10000);

  /**
   * the objects of a school are given only in this school, the users and the schools in all of them
   */
  it('should keep the objects of each school apart', async () => {
    await CacheService.put('students', { objects: [jane] }, _ctx);
    await CacheService.put('users', { objects: [{ ...jane, email: 'jane.smith@testdomain.test' }] }, _ctx);

    // check
    const otherSchool = { ..._ctx, tenantID: 'school2' };
    chai.expect(await get('students', ['jane'], null, otherSchool)).to.deep.equal([]);
    chai.expect(await get('professors', ['jane'])).to.deep.equal([]);
    chai.expect(await get('users', ['jane'], { id: 1 }, otherSchool)).to.deep.equal([{ id: 'jane' }]);

    // check: without a school only the ones of all the schools
    const noSchool = { ..._ctx, tenantID: undefined };
    chai.expect(await get('users', ['jane'], { id: 1 }, noSchool)).to.deep.equal([{ id: 'jane' }]);
    const res = await CacheService.getAllByIDs('students', { ids: ['jane'] }, noSchool);
    chai.expect(res.status).to.equal(400);
    chai.expect(res.error.message).to.equal('Missing tenant');
  }).timeout(10000);

  /**
   * the notification first, then the change stream: the older object is not given after the notification, the changed one
   * is given after the stream
   */
  it('should use the notification when it comes first', async () => {
    await CacheService.put('students', { objects: [jane] }, _ctx);
    const changed = { ...jane, groups: [], modifiedCount: 4 };

    // call: the notification (only its version: a notification does not have all the fields)
    const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 };
    const res = await CacheService.notification({ serviceName: 'students', modified: [notified] }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: true });
    chai.expect(await get('students', ['jane'])).to.deep.equal([]);

    // case: a read that started before the change (or on a secondary that does not have it yet): not cached
    chai.expect((await CacheService.put('students', { objects: [jane] }, _ctx)).value).to.equal(0);
    chai.expect(await get('students', ['jane'])).to.deep.equal([]);

    // call: the change stream brings the object
    stream.onChange(changeOfJane('update', changed));
    chai.expect(await get('students', ['jane'], { id: 1, groups: 1 })).to.deep.equal([{ id: 'jane', groups: [] }]);
  }).timeout(10000);

  /**
   * the change stream first, then the notification: it changes nothing, and neither does an older one that comes late
   */
  it('should use the change stream when it comes first', async () => {
    await CacheService.put('students', { objects: [jane] }, _ctx);

    // call: the change stream
    stream.onChange(changeOfJane('update', { ...jane, modifiedCount: 5 }));
    chai.expect(await get('students', ['jane'], { modifiedCount: 1 })).to.deep.equal([{ modifiedCount: 5 }]);

    // call: the notifications of this change and of the one before
    for (const modifiedCount of [5, 4]) {
      const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount };
      const res = await CacheService.notification({ serviceName: 'students', modified: [notified] }, _ctx);
      chai.expect(res.value).to.equal(false);
    }

    // case: an older change of the stream, given again after it was opened again
    stream.onChange(changeOfJane('update', { ...jane, modifiedCount: 4 }));
    chai.expect(await get('students', ['jane'], { modifiedCount: 1 })).to.deep.equal([{ modifiedCount: 5 }]);

    // case: a change by hand in the database, which does not count: the stream has the last object
    stream.onChange(changeOfJane('update', { ...jane, modifiedCount: 5, groups: [] }));
    chai.expect(await get('students', ['jane'], { groups: 1 })).to.deep.equal([{ groups: [] }]);
  }).timeout(10000);

  /**
   * a removed object is not given, and a read that started before does not bring it back; the same id created again is
   * another object
   */
  it('should not bring back a removed object', async () => {
    const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 3 };
    const cases = {
      notification: () => CacheService.notification({ serviceName: 'students', removed: [notified] }, _ctx),
      stream: () => stream.onChange(changeOfJane('delete')),
    };
    for (const [name, remove] of Object.entries(cases)) {
      // both when the object is cached and when it is not (a stream gives only the id of the database)
      for (const objects of [[jane], []]) {
        stream.onLost();
        stream.onOpen();
        await CacheService.put('students', { objects }, _ctx);

        // call
        await remove();

        // check
        chai.expect((await CacheService.put('students', { objects: [jane] }, _ctx)).value, name).to.equal(0);
        chai.expect(await get('students', ['jane']), name).to.deep.equal([]);
      }

      // case: created again (another id of the database)
      const again = { ...jane, _id: 'database-jane2', createdTimestamp: '2026-11-01T08:00:00.000Z', modifiedCount: 1 };
      chai.expect((await CacheService.put('students', { objects: [again] }, _ctx)).value, name).to.equal(1);
      chai.expect(await get('students', ['jane'], { modifiedCount: 1 }), name).to.deep.equal([{ modifiedCount: 1 }]);
    }
  }).timeout(10000);

  /**
   * a record that got another id (a trace linked to the user invited again): nothing is given for its previous id
   */
  it('should follow an object that got another id', async () => {
    const linked = { ...jane, id: 'jane2', modifiedCount: 4 };
    const notified = { id: 'jane2', previousID: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 };

    // call: the change stream
    await CacheService.put('students', { objects: [jane] }, _ctx);
    stream.onChange(changeOfJane('update', linked));
    chai.expect(await get('students', ['jane', 'jane2'], { id: 1 })).to.deep.equal([{ id: 'jane2' }]);

    // case: a read that started before: the previous id is not cached again
    chai.expect((await CacheService.put('students', { objects: [jane] }, _ctx)).value).to.equal(0);
    chai.expect(await get('students', ['jane', 'jane2'], { id: 1 })).to.deep.equal([{ id: 'jane2' }]);

    // call: the notification
    stream.onLost();
    stream.onOpen();
    await CacheService.put('students', { objects: [jane] }, _ctx);
    await CacheService.notification({ serviceName: 'students', modified: [notified] }, _ctx);
    chai.expect(await get('students', ['jane', 'jane2'])).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a deleted school: its collections are dropped, its objects are not given anymore, the ones of the others are
   */
  it('should remove the objects of a dropped collection', async () => {
    const otherSchool = { ..._ctx, tenantID: 'school10' };
    await CacheService.put('students', { objects: [jane] }, _ctx);
    await CacheService.put('students', { objects: [{ ...jane, _id: 'database-jane10' }] }, otherSchool);

    // call
    stream.onChange({ operationType: 'drop', ns: { coll: 'students_school1' } });

    // check
    chai.expect(await get('students', ['jane'])).to.deep.equal([]);
    chai.expect(await get('students', ['jane'], { id: 1 }, otherSchool)).to.deep.equal([{ id: 'jane' }]);
  }).timeout(10000);

  /**
   * without the change stream nothing is cached or given: the changes are not known
   */
  it('should be closed and empty while the change stream is lost', async () => {
    await CacheService.put('students', { objects: [jane] }, _ctx);

    // call
    stream.onLost();

    // check
    const res = await CacheService.getAllByIDs('students', { ids: ['jane'] }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { isOpen: false, objects: [] } });
    chai.expect(await CacheService.put('students', { objects: [jane] }, _ctx)).to.deep.equal({ status: 200, value: 0 });

    // call: open again: empty
    stream.onOpen();
    const resOpen = await CacheService.getAllByIDs('students', { ids: ['jane'] }, _ctx);
    chai.expect(resOpen.value).to.deep.equal({ isOpen: true, objects: [] });
  }).timeout(10000);

  /**
   * the limits: each service has its own size, and an object that was not used for its time to live is not given
   */
  it('should limit the objects of each service', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    process.env.SMALL_API_CACHE_LIMITS = 'size=1MB;ttl=60s;classes=2MB';
    await CacheService.init();
    stream.onOpen();

    // call: 10 objects of about 200 KB in two services
    const objects = Array.from({ length: 10 }, (item, index) => ({
      _id: `database${index}`,
      id: `id${index}`,
      description: 'x'.repeat(200 * 1024),
      createdTimestamp: jane.createdTimestamp,
      modifiedCount: 1,
    }));
    const ids = objects.map((obj) => obj.id);
    await CacheService.put('locations', { objects }, _ctx);
    await CacheService.put('classes', { objects }, _ctx);

    // check: the last ones, as many as they fit in 1 MB and in 2 MB
    chai.expect((await get('locations', ids, { id: 1 })).map((obj) => obj.id)).to.deep.equal(ids.slice(5));
    chai.expect(await get('classes', ids, { id: 1 })).to.have.length(10);

    // check: a class that is used stays after the time to live of the others, until it is not used for this long
    clock.tick(59 * 1000);
    chai.expect(await get('classes', ['id0'], { id: 1 })).to.deep.equal([{ id: 'id0' }]);
    clock.tick(59 * 1000);
    chai.expect(await get('classes', ids, { id: 1 })).to.deep.equal([{ id: 'id0' }]);
    clock.tick(60 * 1000);
    chai.expect(await get('classes', ids, { id: 1 })).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a wrong call is refused: a service that is not cached (the logins and the sessions, the events), wrong values
   */
  it('should refuse a wrong call', async () => {
    for (const serviceName of ['users-auth', 'events', 'constructor']) {
      chai.expect((await CacheService.getAllByIDs(serviceName, { ids: ['a'] }, _ctx)).status).to.equal(400);
      chai.expect((await CacheService.put(serviceName, { objects: [] }, _ctx)).status).to.equal(400);
      chai.expect((await CacheService.notification({ serviceName, added: [] }, _ctx)).status).to.equal(400);
    }
    chai.expect((await CacheService.getAllByIDs('students', {}, _ctx)).status).to.equal(400);
    chai.expect((await CacheService.put('students', { objects: [{ name: 'Jane' }] }, _ctx)).status).to.equal(400);
    chai.expect((await CacheService.notification({ modified: [] }, _ctx)).status).to.equal(400);

    // case: a notified object without its version: the cached object can be older, it is removed
    await CacheService.put('students', { objects: [jane] }, _ctx);
    await CacheService.notification({ serviceName: 'students', modified: [{ id: 'jane' }] }, _ctx);
    chai.expect(await get('students', ['jane'])).to.deep.equal([]);
  }).timeout(10000);
});
