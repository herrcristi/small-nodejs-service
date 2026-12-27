const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const CacheDatabase = require('../../../services/cache/cache.database.js');
const CacheService = require('../../../services/cache/cache.service.js');

/**
 * the database and its change stream are stubs: a read finds the objects of `database`, and the handlers of the stream
 * (onOpen, onChange, onLost) are called by the tests, as the stream does; a real database and its stream are in
 * functional.cache.test.js
 */
describe('Cache Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  const serviceNames = ['users', 'users-auth', 'students', 'classes', 'locations', 'events'];
  let stream = null; // the handlers of the change stream
  let database = []; // the objects of the database
  let stubGetOne = null;
  let stubGetAllByIDs = null;

  // jane, a student of school1, as her record is in the database
  const jane = {
    _id: 'database-jane',
    id: 'jane',
    user: { id: 'jane', name: 'Jane Smith', email: 'jane.smith@testdomain.test' },
    groups: [{ id: 'group1', name: 'A' }],
    createdTimestamp: '2026-10-01T08:00:00.000Z',
    modifiedCount: 3,
  };
  const john = { ...jane, _id: 'database-john', id: 'john', modifiedCount: 1 };

  /**
   * an object without its id of the database, as the cache gives it
   */
  const withoutDatabaseID = (obj) => {
    const fields = { ...obj };
    delete fields._id;
    return fields;
  };

  /**
   * read objects of a service: { objects, readIDs } the objects given, and the ids that were read in the database
   */
  const read = async (serviceName, ids, projection, ctx = _ctx) => {
    stubGetAllByIDs.resetHistory();
    const r = await CacheService.getAllByIDs({ serviceName }, ids, projection, ctx);
    chai.expect(r.status).to.equal(200);
    chai.expect(stubGetAllByIDs.callCount).to.be.below(2);
    const readIDs = stubGetAllByIDs.firstCall?.args[1] || [];
    return { objects: r.value, readIDs };
  };

  /**
   * if an object is given by the cache, without a read of the database (a read caches it, when it can be cached)
   */
  const isCached = async (serviceName, id, ctx) => {
    return (await read(serviceName, [id], { id: 1 }, ctx)).readIDs.length === 0;
  };

  /**
   * a change of the record of jane from the change stream; the number of changes only when the change counts it
   */
  const changeOfJane = (operationType, modifiedCount) => ({
    operationType,
    ns: { coll: 'students_school1' },
    documentKey: { _id: jane._id },
    ...(modifiedCount && { updateDescription: { updatedFields: { modifiedCount } } }),
  });

  /**
   * a notification of the students
   */
  const notify = (type, obj) => CacheService.notification({ serviceName: 'students', [type]: [obj] }, _ctx);

  /**
   * an empty and open cache
   */
  const reopen = () => {
    stream.onLost();
    stream.onOpen();
  };

  before(async function () {});

  beforeEach(async function () {
    database = [jane, john];
    const find = (id) => database.find((obj) => obj.id === id);
    stubGetOne = sinon.stub(DbOpsUtils, 'getOne').callsFake(async (config, id) => {
      const obj = find(id);
      return obj
        ? { status: 200, value: structuredClone(obj), time: 2 }
        : { status: 404, error: { message: `Not found ${id}` } };
    });
    stubGetAllByIDs = sinon.stub(DbOpsUtils, 'getAllByIDs').callsFake(async (config, ids) => {
      return { status: 200, value: structuredClone(ids.map(find).filter((obj) => obj)), time: 2 };
    });
    sinon.stub(CacheDatabase, 'followChanges').callsFake((names, handlers) => (stream = handlers));
    await CacheService.init(serviceNames);
    stream.onOpen();
  });

  afterEach(async function () {
    delete process.env.SMALL_API_CACHE_LIMITS;
    await CacheService.init([]); // closed, as at the start of the tests
    sinon.restore();
  });

  after(async function () {});

  /**
   * one object: read once in the database with all its fields, then given by the cache with the fields of each read
   */
  it('should read an object once in the database', async () => {
    const config = { serviceName: 'students' };

    // call: not cached
    const res = await CacheService.getOne(config, 'jane', { _id: 0, 'groups.id': 1 }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { groups: [{ id: 'group1' }] }, time: 2 });
    chai.expect(stubGetOne.firstCall.args).to.deep.equal([config, 'jane', {}, _ctx, null]);

    // call: cached, with other fields, or without some of them
    const resID = await CacheService.getOne(config, 'jane', { _id: 0, id: 1 }, _ctx);
    chai.expect(resID.status).to.equal(200);
    chai.expect(resID.value).to.deep.equal({ id: 'jane' });
    const resWithout = await CacheService.getOne(config, 'jane', { user: 0 }, _ctx);
    chai.expect(resWithout.value.user).to.equal(undefined);
    chai.expect(resWithout.value.groups).to.deep.equal(jane.groups);
    chai.expect(stubGetOne.callCount).to.equal(1);

    // check: each reader has its own object, without the id of the database
    const first = await CacheService.getOne(config, 'jane', {}, _ctx);
    first.value.groups.push({ id: 'group2' });
    const second = await CacheService.getOne(config, 'jane', {}, _ctx);
    chai.expect(second.value).to.deep.equal(withoutDatabaseID(jane));

    // case: it does not exist: the answer of the database, each time
    for (let i = 1; i <= 2; i++) {
      chai.expect((await CacheService.getOne(config, 'missing', {}, _ctx)).status).to.equal(404);
      chai.expect(stubGetOne.callCount).to.equal(1 + i);
    }
  }).timeout(10000);

  /**
   * several objects, some of them cached: only the others are read in the database
   */
  it('should read in the database only the objects that are not cached', async () => {
    // call: nothing is cached: one read for all of them (an id asked twice is read once)
    const first = await read('students', ['jane', 'jane'], { _id: 0, id: 1 });
    chai.expect(first).to.deep.equal({ objects: [{ id: 'jane' }], readIDs: ['jane'] });

    // call: jane is cached: only the others are read, with all their fields
    const second = await read('students', ['jane', 'john', 'missing'], { _id: 0, id: 1 });
    chai.expect(second.readIDs).to.deep.equal(['john', 'missing']);
    chai.expect(second.objects).to.deep.equal([{ id: 'jane' }, { id: 'john' }]);
    chai.expect(stubGetAllByIDs.firstCall.args[2]).to.deep.equal({});

    // call: all are cached: no read
    const third = await read('students', ['jane', 'john'], { _id: 0, id: 1, modifiedCount: 1 });
    chai.expect(third.readIDs).to.deep.equal([]);
    chai.expect(third.objects).to.deep.equal([
      { id: 'jane', modifiedCount: 3 },
      { id: 'john', modifiedCount: 1 },
    ]);

    // case: the read of the others fails: the failure, not only the cached ones
    stubGetAllByIDs.resolves({ status: 503, error: { message: 'No free database connection in time' } });
    const failed = await CacheService.getAllByIDs({ serviceName: 'students' }, ['jane', 'other'], {}, _ctx);
    chai.expect(failed.status).to.equal(503);
  }).timeout(10000);

  /**
   * the objects of a school are given only in this school, the users in all of them
   */
  it('should keep the objects of each school apart', async () => {
    const otherSchool = { ..._ctx, tenantID: 'school2' };
    const noSchool = { ..._ctx, tenantID: undefined };
    await read('students', ['jane']);
    await read('users', ['jane']);

    // check
    chai.expect(await isCached('students', 'jane', otherSchool)).to.equal(false);
    chai.expect(await isCached('users', 'jane', otherSchool)).to.equal(true);
    chai.expect(await isCached('users', 'jane', noSchool)).to.equal(true);

    // check: without a school only the users: the students are read in the database, and not cached
    chai.expect(await isCached('students', 'jane', noSchool)).to.equal(false);
    chai.expect(await isCached('students', 'jane', noSchool)).to.equal(false);
    const notified = { serviceName: 'students', removed: [withoutDatabaseID(jane)] };
    chai.expect((await CacheService.notification(notified, noSchool)).value).to.equal(false);
  }).timeout(10000);

  /**
   * only the services of the process whose objects are cached: the others are read in the database, their notifications
   * change nothing
   */
  it('should cache only the services of the process', async () => {
    chai
      .expect(CacheDatabase.followChanges.firstCall.args[0].sort())
      .to.deep.equal(['classes', 'locations', 'students', 'users']);
    for (const serviceName of ['users-auth', 'events', 'professors']) {
      await read(serviceName, ['jane']);
      chai.expect(await isCached(serviceName, 'jane'), serviceName).to.equal(false);
      const res = await CacheService.notification({ serviceName, added: [jane] }, _ctx);
      chai.expect(res, serviceName).to.deep.equal({ status: 200, value: false });
    }

    // case: a process without any of them: no change stream
    CacheDatabase.followChanges.resetHistory();
    await CacheService.init(['users-auth', 'events']);
    chai.expect(CacheDatabase.followChanges.callCount).to.equal(0);
    await read('students', ['jane']);
    chai.expect(await isCached('students', 'jane')).to.equal(false);
  }).timeout(10000);

  /**
   * a read that must see the writes just done is never answered by the cache, and is not cached
   */
  it('should read on the primary only in the database', async () => {
    const config = { serviceName: 'students' };
    const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    await read('students', ['jane']);
    stubGetAllByIDs.resetHistory();

    // call
    await CacheService.getOne(config, 'jane', { id: 1 }, _ctx, primary);
    await CacheService.getAllByIDs(config, ['jane'], { id: 1 }, _ctx, primary);

    // check: the same reads
    chai.expect(stubGetOne.firstCall.args).to.deep.equal([config, 'jane', { id: 1 }, _ctx, primary]);
    chai.expect(stubGetAllByIDs.firstCall.args).to.deep.equal([config, ['jane'], { id: 1 }, _ctx, primary]);
  }).timeout(10000);

  /**
   * the notification first, then the change stream: the object is read again once, not twice
   */
  it('should use the notification when it comes first', async () => {
    await read('students', ['jane']);

    // call: the notification (only the version of the object)
    const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 };
    chai.expect(await notify('modified', notified)).to.deep.equal({ status: 200, value: true });

    // case: the read of a secondary that does not have the change yet: given, not cached
    const late = await read('students', ['jane'], { modifiedCount: 1 });
    chai.expect(late).to.deep.equal({ objects: [{ modifiedCount: 3 }], readIDs: ['jane'] });
    chai.expect(await isCached('students', 'jane')).to.equal(false);

    // check: the changed object is cached, and stays when the change stream brings the same change
    database = [{ ...jane, modifiedCount: 4 }];
    await read('students', ['jane']);
    stream.onChange(changeOfJane('update', 4));
    const cached = await read('students', ['jane'], { modifiedCount: 1 });
    chai.expect(cached).to.deep.equal({ objects: [{ modifiedCount: 4 }], readIDs: [] });
  }).timeout(10000);

  /**
   * the change stream first, then the notification: it changes nothing, and neither does an older one that comes late
   */
  it('should use the change stream when it comes first', async () => {
    await read('students', ['jane']);

    // call: the change stream: read again
    stream.onChange(changeOfJane('update', 5));
    database = [{ ...jane, modifiedCount: 5 }];
    const changed = await read('students', ['jane'], { modifiedCount: 1 });
    chai.expect(changed).to.deep.equal({ objects: [{ modifiedCount: 5 }], readIDs: ['jane'] });

    // call: the notifications of this change and of the one before: it stays cached
    for (const modifiedCount of [5, 4]) {
      const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount };
      chai.expect((await notify('modified', notified)).value).to.equal(false);
    }
    chai.expect(await isCached('students', 'jane')).to.equal(true);

    // call: an older change of the stream, given again after it was opened again: it stays cached too
    stream.onChange(changeOfJane('update', 4));
    chai.expect(await isCached('students', 'jane')).to.equal(true);
  }).timeout(10000);

  /**
   * a change while the object is read: the read has the object before the change, it is given but not cached; also when
   * the object was not in the cache (the change stream gives only the id of the database)
   */
  it('should not cache an object read before its change', async () => {
    let endRead = null;
    stubGetOne.callsFake(async () => {
      const value = structuredClone(jane);
      await new Promise((resolve) => (endRead = resolve));
      return { status: 200, value };
    });

    // call: the change comes during the read
    const reading = CacheService.getOne({ serviceName: 'students' }, 'jane', { modifiedCount: 1 }, _ctx);
    stream.onChange(changeOfJane('update', 4));
    endRead();
    chai.expect((await reading).value).to.deep.equal({ modifiedCount: 3 });
    chai.expect(await isCached('students', 'jane')).to.equal(false);

    // check: with the change it is cached
    database = [{ ...jane, modifiedCount: 4 }];
    await read('students', ['jane']);
    chai.expect(await isCached('students', 'jane')).to.equal(true);

    // case: the change stream is lost during the read: its changes are not known, not cached
    reopen();
    const readingLost = CacheService.getOne({ serviceName: 'students' }, 'jane', { modifiedCount: 1 }, _ctx);
    stream.onLost();
    endRead();
    await readingLost;
    stream.onOpen();
    chai.expect(await isCached('students', 'jane')).to.equal(false);
  }).timeout(10000);

  /**
   * a change by hand in the database, which does not count: its versions can not be compared, so the object is not cached
   * for a while
   */
  it('should not cache for a while an object changed without counting it', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 });
    for (const operationType of ['update', 'replace']) {
      reopen();
      await read('students', ['jane']);

      // call
      stream.onChange(changeOfJane(operationType));

      // check: read in the database, until no older object can come anymore
      chai.expect(await isCached('students', 'jane'), operationType).to.equal(false);
      chai.expect(await isCached('students', 'jane'), operationType).to.equal(false);
      clock.tick(CacheService.Constants.ChangedExpiresIn * 1000);
      await read('students', ['jane']);
      chai.expect(await isCached('students', 'jane'), operationType).to.equal(true);
    }
  }).timeout(10000);

  /**
   * a patch writes the fields first, then counts the change (DbOpsUtils.patch): the object is cached again after it, not
   * only when the first write is forgotten
   */
  it('should cache an object again just after a patch', async () => {
    await read('students', ['jane']);
    database = [{ ...jane, groups: [], modifiedCount: 4 }];

    // call: the notification, a read of the changed object, then the two changes of the stream
    await notify('modified', { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 });
    await read('students', ['jane']);
    stream.onChange(changeOfJane('update'));
    stream.onChange(changeOfJane('update', 4));

    // check: read once more, then cached
    const again = await read('students', ['jane'], { groups: 1 });
    chai.expect(again).to.deep.equal({ objects: [{ groups: [] }], readIDs: ['jane'] });
    chai.expect(await isCached('students', 'jane')).to.equal(true);
  }).timeout(10000);

  /**
   * a removed object is not given, and a read that started before does not bring it back; the same id created again is
   * another object
   */
  it('should not bring back a removed object', async () => {
    const cases = {
      notification: () => notify('removed', withoutDatabaseID(jane)),
      stream: () => stream.onChange(changeOfJane('delete')),
    };
    for (const [name, remove] of Object.entries(cases)) {
      // when the object is cached, and when it is not
      for (const cachedIDs of [['jane'], []]) {
        reopen();
        database = [jane];
        await read('students', cachedIDs);

        // call
        await remove();

        // check: the reads that started before still find it, it is not cached
        chai.expect(await isCached('students', 'jane'), name).to.equal(false);
        chai.expect(await isCached('students', 'jane'), name).to.equal(false);
      }

      // case: created again (another id of the database)
      database = [{ ...jane, _id: 'database-jane2', createdTimestamp: '2026-11-01T08:00:00.000Z', modifiedCount: 1 }];
      await read('students', ['jane']);
      const again = await read('students', ['jane'], { modifiedCount: 1 });
      chai.expect(again, name).to.deep.equal({ objects: [{ modifiedCount: 1 }], readIDs: [] });
    }
  }).timeout(10000);

  /**
   * a removed object that is put back as it was (a backup): cached again after a while
   */
  it('should cache again a removed object that is back', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 });
    const cases = {
      // the change stream: until no read that started before the removal can come anymore
      stream: { remove: () => stream.onChange(changeOfJane('delete')), time: CacheService.Constants.ChangedExpiresIn },
      // the notification: only the version is known, for the time to live of the cache (24 hours), whatever the reads
      notification: { remove: () => notify('removed', withoutDatabaseID(jane)), time: 24 * 60 * 60 },
    };
    for (const [name, { remove, time }] of Object.entries(cases)) {
      reopen();
      await read('students', ['jane']);
      await remove();

      // check: read many times meanwhile
      clock.tick((time * 1000) / 2);
      chai.expect(await isCached('students', 'jane'), name).to.equal(false);
      chai.expect(await isCached('students', 'jane'), name).to.equal(false);
      clock.tick((time * 1000) / 2);
      await read('students', ['jane']);
      chai.expect(await isCached('students', 'jane'), name).to.equal(true);
    }
  }).timeout(10000);

  /**
   * a record that got another id (the record of a deleted user, linked to the user invited again): nothing is given for
   * its previous id
   */
  it('should follow an object that got another id', async () => {
    const linked = { ...jane, id: 'jane2', modifiedCount: 4 };
    const notified = { ...withoutDatabaseID(linked), previousID: 'jane' };
    const cases = {
      notification: () => notify('modified', notified),
      stream: () => stream.onChange(changeOfJane('update', 4)),
    };
    for (const [name, change] of Object.entries(cases)) {
      reopen();
      database = [jane];
      await read('students', ['jane']);

      // call
      await change();
      database = [linked];

      // check
      const res = await read('students', ['jane', 'jane2'], { id: 1 });
      chai.expect(res, name).to.deep.equal({ objects: [{ id: 'jane2' }], readIDs: ['jane', 'jane2'] });
      chai.expect(await isCached('students', 'jane2'), name).to.equal(true);

      // case: a read that started before the change: the previous id is not cached again
      database = [jane];
      await read('students', ['jane']);
      chai.expect(await isCached('students', 'jane'), name).to.equal(false);
    }
  }).timeout(10000);

  /**
   * the next changes of an object whose version only is known are followed too
   */
  it('should follow the changes of an object that is not read again yet', async () => {
    await read('students', ['jane']);
    stream.onChange(changeOfJane('update', 4));

    // call: another change before the next read
    stream.onChange(changeOfJane('update', 5));

    // check: the object with 4 changes (a secondary that is late) is not cached, the one with 5 is
    database = [{ ...jane, modifiedCount: 4 }];
    await read('students', ['jane']);
    chai.expect(await isCached('students', 'jane')).to.equal(false);
    database = [{ ...jane, modifiedCount: 5 }];
    await read('students', ['jane']);
    chai.expect(await isCached('students', 'jane')).to.equal(true);
  }).timeout(10000);

  /**
   * a deleted school: its collections are dropped, its objects are not given anymore, the ones of the others are
   */
  it('should remove the objects of a dropped collection', async () => {
    const otherSchool = { ..._ctx, tenantID: 'school10' };
    await read('students', ['jane']);
    database = [{ ...jane, _id: 'database-jane10' }];
    await read('students', ['jane'], {}, otherSchool);

    // call
    stream.onChange({ operationType: 'drop', ns: { coll: 'students_school1' } });

    // check
    chai.expect(await isCached('students', 'jane', otherSchool)).to.equal(true);
    chai.expect(await isCached('students', 'jane')).to.equal(false);
  }).timeout(10000);

  /**
   * without the change stream nothing is cached: the changes are not known
   */
  it('should be closed and empty while the change stream is lost', async () => {
    const config = { serviceName: 'students' };
    await read('students', ['jane']);

    // call
    stream.onLost();

    // check: the same reads as without the cache
    await CacheService.getOne(config, 'jane', { id: 1 }, _ctx);
    chai.expect(stubGetOne.firstCall.args).to.deep.equal([config, 'jane', { id: 1 }, _ctx, null]);
    chai.expect(await isCached('students', 'jane')).to.equal(false);
    chai.expect(stubGetAllByIDs.firstCall.args[2]).to.deep.equal({ id: 1 });

    // call: open again: empty, then it caches again
    stream.onOpen();
    chai.expect(await isCached('students', 'jane')).to.equal(false);
    chai.expect(await isCached('students', 'jane')).to.equal(true);
  }).timeout(10000);

  /**
   * the limits: each service has its own size, and an object that was not used for its time to live is not given
   */
  it('should limit the objects of each service', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 });
    process.env.SMALL_API_CACHE_LIMITS = 'size=1MB;ttl=60s;classes=2MB';
    await CacheService.init(serviceNames);
    stream.onOpen();

    // call: 10 objects of about 200 KB in two services
    database = Array.from({ length: 10 }, (item, index) => ({
      _id: `database${index}`,
      id: `id${index}`,
      description: 'x'.repeat(200 * 1024),
      createdTimestamp: jane.createdTimestamp,
      modifiedCount: 1,
    }));
    const ids = database.map((obj) => obj.id);
    await read('locations', ids);
    await read('classes', ids);

    // check: the last ones, as many as they fit in 1 MB and in 2 MB
    chai.expect((await read('classes', ids)).readIDs).to.deep.equal([]);
    chai.expect((await read('locations', ids)).readIDs).to.deep.equal(ids.slice(0, 5));

    // check: a class that is used stays after the time to live of the others, until it is not used for this long
    clock.tick(59 * 1000);
    chai.expect(await isCached('classes', 'id0')).to.equal(true);
    clock.tick(59 * 1000);
    chai.expect((await read('classes', ids)).readIDs).to.deep.equal(ids.slice(1));
    clock.tick(60 * 1000);
    chai.expect((await read('classes', ids)).readIDs).to.deep.equal(ids);
  }).timeout(10000);

  /**
   * a notified object without its version: the cached object can be older, it is removed
   */
  it('should remove a notified object without its version', async () => {
    await read('students', ['jane']);
    chai.expect((await notify('modified', { id: 'jane' })).value).to.equal(true);
    chai.expect(await isCached('students', 'jane')).to.equal(false);
  }).timeout(10000);
});
