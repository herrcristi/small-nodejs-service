const chai = require('chai');
const sinon = require('sinon');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const CacheDatabase = require('../../../services/cache/cache.database.js');
const CacheService = require('../../../services/cache/cache.service.js');

/**
 * the database and its change stream are stubs: a read finds the objects of `database` (a secondary that is late has the
 * ones of `lateDatabase`), and the handlers of the stream (onOpen, onChange, onLost) are called by the tests, as the
 * stream does; a real database and its stream are in functional.cache.test.js
 */
describe('Cache Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1', userID: 'user1' };
  const config = { serviceName: 'users' };
  const primary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
  const serviceNames = ['schools', 'users-auth', 'users', 'students', 'events'];
  let stream = null; // the handlers of the change stream
  let database = []; // the objects of the database
  let lateDatabase = null; // the objects of a secondary that is late, or null (it has every change)
  let stubGetOne = null;

  // jane, a user, as her record is in the database
  const jane = {
    _id: 'database-jane',
    id: 'jane',
    name: 'Jane Smith',
    schools: [{ id: 'school1', roles: ['student'] }],
    createdTimestamp: '2026-10-01T08:00:00.000Z',
    modifiedCount: 3,
  };

  /**
   * an object without its id of the database, as the cache gives it
   */
  const withoutDatabaseID = (obj) => {
    const fields = { ...obj };
    delete fields._id;
    return fields;
  };

  /**
   * read an object: { obj, isCached } the object (undefined: it does not exist), and if the cache gave it, without a read
   * of the database (a read caches it, when it can be cached)
   */
  const read = async (id = 'jane', serviceName = 'users') => {
    stubGetOne.resetHistory();
    const r = await CacheService.getOne({ serviceName }, id, { _id: 0 }, _ctx);
    return { obj: r.value, isCached: !stubGetOne.callCount };
  };

  /**
   * if an object is given by the cache
   */
  const isCached = async (id, serviceName) => (await read(id, serviceName)).isCached;

  /**
   * a change of the record of jane from the change stream; the number of changes only when the change counts it
   */
  const changeOfJane = (operationType, modifiedCount) => ({
    operationType,
    ns: { coll: 'users' },
    documentKey: { _id: jane._id },
    ...(modifiedCount && { updateDescription: { updatedFields: { modifiedCount } } }),
  });

  /**
   * a notification of the users
   */
  const notify = (type, obj) => CacheService.notification({ serviceName: 'users', [type]: [obj] }, _ctx);

  /**
   * an empty and open cache
   */
  const reopen = () => {
    stream.onLost();
    stream.onOpen();
  };

  before(async function () {});

  beforeEach(async function () {
    database = [jane];
    lateDatabase = null;
    stubGetOne = sinon.stub(DbOpsUtils, 'getOne').callsFake(async (usedConfig, id, projection, usedCtx, options) => {
      const isPrimaryRead = options?.readPreference === DbOpsUtils.Constants.ReadPrimary;
      const objects = isPrimaryRead ? database : lateDatabase || database;
      const obj = objects.find((item) => item.id === id);
      return obj
        ? { status: 200, value: structuredClone(obj), time: 2 }
        : { status: 404, error: { message: `Not found ${id}` } };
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
    // call: not cached
    const res = await CacheService.getOne(config, 'jane', { _id: 0, 'schools.id': 1 }, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: { schools: [{ id: 'school1' }] }, time: 2 });
    chai.expect(stubGetOne.firstCall.args).to.deep.equal([config, 'jane', {}, _ctx, null]);

    // call: cached, with other fields, or without some of them
    const resID = await CacheService.getOne(config, 'jane', { _id: 0, id: 1 }, _ctx);
    chai.expect(resID.status).to.equal(200);
    chai.expect(resID.value).to.deep.equal({ id: 'jane' });
    const resWithout = await CacheService.getOne(config, 'jane', { name: 0 }, _ctx);
    chai.expect(resWithout.value.name).to.equal(undefined);
    chai.expect(resWithout.value.schools).to.deep.equal(jane.schools);
    chai.expect(stubGetOne.callCount).to.equal(1);

    // check: each reader has its own object, without the id of the database
    const first = await CacheService.getOne(config, 'jane', {}, _ctx);
    first.value.schools.push({ id: 'school2' });
    const second = await CacheService.getOne(config, 'jane', {}, _ctx);
    chai.expect(second.value).to.deep.equal(withoutDatabaseID(jane));

    // case: it does not exist, or the read fails: the answer of the database, each time
    for (let i = 1; i <= 2; i++) {
      chai.expect((await CacheService.getOne(config, 'missing', {}, _ctx)).status).to.equal(404);
      chai.expect(stubGetOne.callCount).to.equal(1 + i);
    }
    stubGetOne.resolves({ status: 503, error: { message: 'No free database connection in time' } });
    chai.expect((await CacheService.getOne(config, 'john', {}, _ctx)).status).to.equal(503);
  }).timeout(10000);

  /**
   * a process caches the sessions when it runs users-auth and the users when it runs users; the objects of its other
   * services are read in the database, their notifications change nothing
   */
  it('should cache only the sessions and the users', async () => {
    // check: the two collections; each one has its own objects
    chai.expect(CacheDatabase.followChanges.firstCall.args[0]).to.deep.equal(['users-auth-sessions', 'users']);
    await read('jane', 'users');
    chai.expect(await isCached('jane', 'users-auth-sessions')).to.equal(false);
    chai.expect(await isCached('jane', 'users-auth-sessions')).to.equal(true);
    chai.expect(await isCached('jane', 'users')).to.equal(true);

    // check: not the passwords (the collection users-auth), nor the objects of the schools
    for (const serviceName of ['users-auth', 'schools', 'students', 'events']) {
      await read('jane', serviceName);
      chai.expect(await isCached('jane', serviceName), serviceName).to.equal(false);
      const res = await CacheService.notification({ serviceName, added: [jane] }, _ctx);
      chai.expect(res, serviceName).to.deep.equal({ status: 200, value: false });
    }

    // case: one process for each service: only its own ones
    CacheDatabase.followChanges.resetHistory();
    await CacheService.init(['users-auth']);
    stream.onOpen();
    chai.expect(CacheDatabase.followChanges.firstCall.args[0]).to.deep.equal(['users-auth-sessions']);
    await read('jane', 'users');
    chai.expect(await isCached('jane', 'users')).to.equal(false);

    // case: a process without any of them: no change stream
    CacheDatabase.followChanges.resetHistory();
    await CacheService.init(['classes', 'locations']);
    chai.expect(CacheDatabase.followChanges.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * a read that must see the writes just done is never answered by the cache, and is not cached
   */
  it('should read on the primary only in the database', async () => {
    await read();
    stubGetOne.resetHistory();

    // call
    await CacheService.getOne(config, 'jane', { id: 1 }, _ctx, primary);

    // check: the same read
    chai.expect(stubGetOne.args).to.deep.equal([[config, 'jane', { id: 1 }, _ctx, primary]]);

    // check: not cached by it
    reopen();
    await CacheService.getOne(config, 'jane', { id: 1 }, _ctx, primary);
    chai.expect(await isCached()).to.equal(false);
  }).timeout(10000);

  /**
   * the notification first, then the change stream: the object is read again once, not twice
   */
  it('should use the notification when it comes first', async () => {
    await read();

    // call: the notification (only the version of the object)
    const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 };
    chai.expect(await notify('modified', notified)).to.deep.equal({ status: 200, value: true });

    // check: the changed object is cached, and stays when the change stream brings the same change
    database = [{ ...jane, modifiedCount: 4 }];
    chai.expect(await isCached()).to.equal(false);
    stream.onChange(changeOfJane('update', 4));
    const res = await read();
    chai.expect(res.isCached).to.equal(true);
    chai.expect(res.obj.modifiedCount).to.equal(4);
  }).timeout(10000);

  /**
   * the change stream first, then the notification: it changes nothing, and neither does an older one that comes late
   */
  it('should use the change stream when it comes first', async () => {
    await read();

    // call: the change stream: read again
    stream.onChange(changeOfJane('update', 5));
    database = [{ ...jane, modifiedCount: 5 }];
    const changed = await read();
    chai.expect(changed.isCached).to.equal(false);
    chai.expect(changed.obj.modifiedCount).to.equal(5);

    // call: the notifications of this change and of the one before: it stays cached
    for (const modifiedCount of [5, 4]) {
      const notified = { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount };
      chai.expect((await notify('modified', notified)).value).to.equal(false);
    }
    chai.expect(await isCached()).to.equal(true);

    // call: an older change of the stream, given again after it was opened again: it stays cached too
    stream.onChange(changeOfJane('update', 4));
    chai.expect(await isCached()).to.equal(true);
  }).timeout(10000);

  /**
   * a secondary that does not have a change yet: its older object is not given, the object is read again on the primary
   * (once: then it is cached)
   */
  it('should read again on the primary an object that is older than its known version', async () => {
    const changed = { ...jane, schools: [], modifiedCount: 4 };
    const cases = {
      notification: () => notify('modified', withoutDatabaseID(changed)),
      stream: () => stream.onChange(changeOfJane('update', 4)),
    };
    for (const [name, change] of Object.entries(cases)) {
      reopen();
      database = [jane];
      await read();

      // call
      database = [changed];
      lateDatabase = [jane];
      await change();
      stubGetOne.resetHistory();
      const res = await CacheService.getOne(config, 'jane', { _id: 0, schools: 1 }, _ctx);

      // check: the secondary, then the primary, with all the fields; the answer has the fields of the read
      chai.expect(res, name).to.deep.equal({ status: 200, value: { schools: [] }, time: 2 });
      chai.expect(stubGetOne.args, name).to.deep.equal([
        [config, 'jane', {}, _ctx, null],
        [config, 'jane', {}, _ctx, primary],
      ]);

      // check: cached, the late secondary is not asked anymore
      chai.expect(await read(), name).to.deep.equal({ obj: withoutDatabaseID(changed), isCached: true });
    }

    // case: removed, and a secondary still has it: not found
    await notify('removed', withoutDatabaseID(changed));
    database = [];
    chai.expect((await CacheService.getOne(config, 'jane', {}, _ctx)).status).to.equal(404);

    // case: the primary does not answer: its error, not the older object
    stubGetOne.withArgs(config, 'jane', {}, _ctx, primary).resolves({ status: 503, error: { message: 'No primary' } });
    const failed = await CacheService.getOne(config, 'jane', {}, _ctx);
    chai.expect(failed).to.deep.equal({ status: 503, error: { message: 'No primary' } });

    // case: the change stream is lost: the versions are not known, the answer of the secondary as without the cache
    stream.onLost();
    chai.expect((await read()).obj.modifiedCount).to.equal(3);
    chai.expect(stubGetOne.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a change while the object is read: the read has the object before the change, it is read again; also when the object
   * was not in the cache (the change stream gives only the id of the database)
   */
  it('should not give an object read before its change', async () => {
    // stub: the first read ends only when the test ends it, with jane as she was at its start
    let endRead = null;
    const isCachedAfter = async () => {
      const count = stubGetOne.callCount;
      await CacheService.getOne(config, 'jane', { _id: 0 }, _ctx);
      return stubGetOne.callCount === count;
    };
    const waitRead = () => {
      stubGetOne.resetHistory();
      stubGetOne.onFirstCall().callsFake(async () => {
        await new Promise((resolve) => (endRead = resolve));
        return { status: 200, value: structuredClone(jane) };
      });
    };

    // call: the change comes during the read
    waitRead();
    const reading = CacheService.getOne(config, 'jane', { modifiedCount: 1 }, _ctx);
    database = [{ ...jane, modifiedCount: 4 }];
    stream.onChange(changeOfJane('update', 4));
    endRead();

    // check: the changed object is given, and cached
    chai.expect((await reading).value).to.deep.equal({ modifiedCount: 4 });
    chai.expect(await isCachedAfter()).to.equal(true);

    // case: the change stream is lost during the read: its changes are not known, not cached
    reopen();
    waitRead();
    const readingLost = CacheService.getOne(config, 'jane', { modifiedCount: 1 }, _ctx);
    stream.onLost();
    endRead();
    chai.expect((await readingLost).value).to.deep.equal({ modifiedCount: 3 });
    stream.onOpen();
    chai.expect(await isCachedAfter()).to.equal(false);
  }).timeout(10000);

  /**
   * a change by hand in the database, which does not count: its versions can not be compared, so the object is not cached
   * for a while
   */
  it('should not cache for a while an object changed without counting it', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 });
    for (const operationType of ['update', 'replace']) {
      reopen();
      await read();

      // call
      stream.onChange(changeOfJane(operationType));

      // check: read in the database, until no older object can come anymore
      chai.expect(await isCached(), operationType).to.equal(false);
      chai.expect(await isCached(), operationType).to.equal(false);
      clock.tick(CacheService.Constants.ChangedExpiresIn * 1000);
      await read();
      chai.expect(await isCached(), operationType).to.equal(true);
    }
  }).timeout(10000);

  /**
   * a patch writes the fields first, then counts the change (DbOpsUtils.patch): the object is cached again after it, not
   * only when the first write is forgotten
   */
  it('should cache an object again just after a patch', async () => {
    await read();
    database = [{ ...jane, schools: [], modifiedCount: 4 }];

    // call: the notification, a read of the changed object, then the two changes of the stream
    await notify('modified', { id: 'jane', createdTimestamp: jane.createdTimestamp, modifiedCount: 4 });
    await read();
    stream.onChange(changeOfJane('update'));
    stream.onChange(changeOfJane('update', 4));

    // check: read once more, then cached
    const again = await read();
    chai.expect(again.isCached).to.equal(false);
    chai.expect(again.obj.schools).to.deep.equal([]);
    chai.expect(await isCached()).to.equal(true);
  }).timeout(10000);

  /**
   * a removed object is not given, and a secondary that still has it does not bring it back; the same id created again
   * is another object
   */
  it('should not bring back a removed object', async () => {
    const cases = {
      notification: () => notify('removed', withoutDatabaseID(jane)),
      stream: () => stream.onChange(changeOfJane('delete')),
    };
    for (const [name, remove] of Object.entries(cases)) {
      // when the object is cached, and when it is not
      for (const isRead of [true, false]) {
        reopen();
        database = [jane];
        lateDatabase = null;
        if (isRead) {
          await read();
        }

        // call
        database = [];
        lateDatabase = [jane];
        await remove();

        // check: the secondary still has it, it is not given and not cached
        for (let i = 1; i <= 2; i++) {
          chai.expect(await read(), name).to.deep.equal({ obj: undefined, isCached: false });
        }
      }

      // case: created again (another id of the database)
      lateDatabase = null;
      database = [{ ...jane, _id: 'database-jane2', createdTimestamp: '2026-11-01T08:00:00.000Z', modifiedCount: 1 }];
      await read();
      const again = await read();
      chai.expect(again.isCached, name).to.equal(true);
      chai.expect(again.obj.modifiedCount, name).to.equal(1);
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
      await read();
      await remove();

      // check: read many times meanwhile
      clock.tick((time * 1000) / 2);
      chai.expect(await isCached(), name).to.equal(false);
      chai.expect(await isCached(), name).to.equal(false);
      clock.tick((time * 1000) / 2);
      await read();
      chai.expect(await isCached(), name).to.equal(true);
    }
  }).timeout(10000);

  /**
   * the next changes of an object whose version only is known are followed too
   */
  it('should follow the changes of an object that is not read again yet', async () => {
    await read();
    stream.onChange(changeOfJane('update', 4));

    // call: another change before the next read
    stream.onChange(changeOfJane('update', 5));

    // check: the object with 4 changes (a secondary that is late) is not given, the one with 5 is, and it is cached
    database = [{ ...jane, modifiedCount: 5 }];
    lateDatabase = [{ ...jane, modifiedCount: 4 }];
    chai.expect((await read()).obj.modifiedCount).to.equal(5);
    chai.expect(await isCached()).to.equal(true);
  }).timeout(10000);

  /**
   * a collection dropped by hand (all the sessions ended at once): its objects are not given anymore, the ones of the
   * other collection are
   */
  it('should remove the objects of a dropped collection', async () => {
    await read('jane', 'users');
    await read('jane', 'users-auth-sessions');

    // call
    stream.onChange({ operationType: 'drop', ns: { coll: 'users-auth-sessions' } });

    // check
    chai.expect(await isCached('jane', 'users-auth-sessions')).to.equal(false);
    chai.expect(await isCached('jane', 'users')).to.equal(true);
  }).timeout(10000);

  /**
   * without the change stream nothing is cached: the changes are not known
   */
  it('should be closed and empty while the change stream is lost', async () => {
    await read();

    // call
    stream.onLost();

    // check: the same read as without the cache
    stubGetOne.resetHistory();
    await CacheService.getOne(config, 'jane', { id: 1 }, _ctx);
    chai.expect(stubGetOne.firstCall.args).to.deep.equal([config, 'jane', { id: 1 }, _ctx, null]);
    chai.expect(await isCached()).to.equal(false);

    // call: open again: empty, then it caches again
    stream.onOpen();
    chai.expect(await isCached()).to.equal(false);
    chai.expect(await isCached()).to.equal(true);
  }).timeout(10000);

  /**
   * the limits: the sessions and the users have each their own size, and an object that was not used for its time to live
   * is not given
   */
  it('should limit the objects of each collection', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'], now: 1000 });
    process.env.SMALL_API_CACHE_LIMITS = 'size=1MB;ttl=60s;users=2MB';
    await CacheService.init(serviceNames);
    stream.onOpen();

    // call: 10 objects of about 200 KB in the two collections
    database = Array.from({ length: 10 }, (item, index) => ({
      _id: `database${index}`,
      id: `id${index}`,
      description: 'x'.repeat(200 * 1024),
      createdTimestamp: jane.createdTimestamp,
      modifiedCount: 1,
    }));
    for (const { id } of database) {
      await read(id, 'users');
      await read(id, 'users-auth-sessions');
    }

    // check: the last ones, as many as they fit in 1 MB and in 2 MB
    chai.expect(await isCached('id5', 'users-auth-sessions')).to.equal(true);
    chai.expect(await isCached('id4', 'users-auth-sessions')).to.equal(false);
    chai.expect(await isCached('id0')).to.equal(true);
    chai.expect(await isCached('id1')).to.equal(true);

    // check: an object that is used stays after the time to live of the others, until it is not used for this long
    clock.tick(59 * 1000);
    chai.expect(await isCached('id0')).to.equal(true);
    clock.tick(59 * 1000);
    chai.expect(await isCached('id0')).to.equal(true);
    chai.expect(await isCached('id1')).to.equal(false);
    clock.tick(60 * 1000);
    chai.expect(await isCached('id0')).to.equal(false);
  }).timeout(10000);

  /**
   * a notified object without its version: the cached object can be older, it is removed
   */
  it('should remove a notified object without its version', async () => {
    await read();
    chai.expect((await notify('modified', { id: 'jane' })).value).to.equal(true);
    chai.expect(await isCached()).to.equal(false);
  }).timeout(10000);
});
