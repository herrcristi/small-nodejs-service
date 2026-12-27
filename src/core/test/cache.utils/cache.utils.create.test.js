const chai = require('chai');
const sinon = require('sinon');

const CacheUtils = require('../../utils/cache.utils.js');

describe('Cache Utils Create', function () {
  // the size of an entry with a key of 1 character and a value of 99: 300 bytes
  const entrySize = CacheUtils.Constants.EntrySize + 100;
  const value = 'x'.repeat(99);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a value is given back with its info, and what the cache takes is known
   */
  it('should set, get and delete entries', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });

    // call: two entries
    chai.expect(CacheUtils.set(cache, 'a', value, { count: 1 })).to.equal(true);
    chai.expect(CacheUtils.set(cache, 'b', 'Jane')).to.equal(true);

    // check
    chai.expect(CacheUtils.get(cache, 'a')).to.deep.equal({ value, info: { count: 1 } });
    chai.expect(CacheUtils.getInfo(cache, 'a')).to.deep.equal({ count: 1 });
    chai.expect(CacheUtils.get(cache, 'b')).to.deep.equal({ value: 'Jane', info: undefined });
    chai.expect(CacheUtils.get(cache, 'c')).to.equal(undefined);
    const size = entrySize + CacheUtils.Constants.EntrySize + 5;
    chai.expect(CacheUtils.getUsage(cache)).to.deep.equal({ count: 2, size });

    // call: a key again: its new value instead of the first one, not both
    CacheUtils.set(cache, 'a', 'John', { count: 2 });
    chai.expect(CacheUtils.get(cache, 'a')).to.deep.equal({ value: 'John', info: { count: 2 } });
    chai.expect(CacheUtils.getUsage(cache).count).to.equal(2);

    // call: deleted, one by one and all of them
    chai.expect(CacheUtils.delete(cache, 'a')).to.equal(true);
    chai.expect(CacheUtils.delete(cache, 'a')).to.equal(false);
    chai.expect(CacheUtils.get(cache, 'a')).to.equal(undefined);
    CacheUtils.deleteAll(cache);
    chai.expect(CacheUtils.getUsage(cache)).to.deep.equal({ count: 0, size: 0 });
  }).timeout(10000);

  /**
   * a full cache deletes the entries that were not used for the longest time, and never takes more than its size
   */
  it('should delete the least recently used entries when it is full', async () => {
    const deleted = [];
    const cache = CacheUtils.create({ maxSize: 3 * entrySize, ttl: 60 }, (key) => deleted.push(key));
    ['a', 'b', 'c'].forEach((key) => CacheUtils.set(cache, key, value));

    // call: 'a' is used, then a new entry comes: 'b' is the one not used for the longest time
    CacheUtils.get(cache, 'a');
    CacheUtils.getInfo(cache, 'b'); // only its info: it is not a use
    CacheUtils.set(cache, 'd', value);

    // check
    chai.expect(deleted).to.deep.equal(['b']);
    chai.expect(CacheUtils.get(cache, 'b')).to.equal(undefined);
    chai.expect(CacheUtils.get(cache, 'a').value).to.equal(value);
    chai.expect(CacheUtils.getUsage(cache)).to.deep.equal({ count: 3, size: 3 * entrySize });

    // case: a larger entry needs the place of two
    CacheUtils.set(cache, 'e', 'x'.repeat(99 + entrySize));
    chai.expect(deleted).to.deep.equal(['b', 'c', 'd']);
    chai.expect(CacheUtils.getUsage(cache)).to.deep.equal({ count: 2, size: 3 * entrySize });

    // case: larger than the whole cache: it is not set, and the older value of its key is not given anymore
    chai.expect(CacheUtils.set(cache, 'a', 'x'.repeat(3 * entrySize))).to.equal(false);
    chai.expect(CacheUtils.get(cache, 'a')).to.equal(undefined);
    chai.expect(CacheUtils.get(cache, 'e')).to.not.equal(undefined);
  }).timeout(10000);

  /**
   * an entry that was not used for the time to live is not given anymore
   */
  it('should not give an entry that was not used for the time to live', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    const deleted = [];
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 }, (key, info) => deleted.push([key, info]));
    CacheUtils.set(cache, 'a', value, 'info of a');

    // call: only its info is read just before its end: it is not a use
    clock.tick(59 * 1000);
    chai.expect(CacheUtils.getInfo(cache, 'a')).to.equal('info of a');
    clock.tick(1000);
    chai.expect(CacheUtils.get(cache, 'a')).to.equal(undefined);

    // check: it does not take place anymore
    chai.expect(deleted).to.deep.equal([['a', 'info of a']]);
    chai.expect(CacheUtils.getUsage(cache)).to.deep.equal({ count: 0, size: 0 });
  }).timeout(10000);

  /**
   * each use of an entry starts its time to live again: it stays as long as it is used
   */
  it('should give an entry as long as it is used', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });
    CacheUtils.set(cache, 'a', value);
    CacheUtils.set(cache, 'b', value);

    // call: 'a' is used every 59 seconds, 'b' is not
    for (let i = 0; i < 10; i++) {
      clock.tick(59 * 1000);
      chai.expect(CacheUtils.get(cache, 'a').value).to.equal(value);
    }
    chai.expect(CacheUtils.get(cache, 'b')).to.equal(undefined);

    // check: not used anymore
    clock.tick(60 * 1000);
    chai.expect(CacheUtils.get(cache, 'a')).to.equal(undefined);
  }).timeout(10000);

  /**
   * the entries of one school are deleted by the start of their key
   */
  it('should delete the entries by the start of their key', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });
    ['school1/class1', 'school1/class2', 'school10/class1'].forEach((key) => CacheUtils.set(cache, key, 'x'));

    // call
    chai.expect(CacheUtils.deleteByPrefix(cache, 'school1/')).to.equal(2);

    // check
    chai.expect(CacheUtils.getInfo(cache, 'school1/class1')).to.equal(undefined);
    chai.expect(CacheUtils.get(cache, 'school10/class1')).to.deep.equal({ value: 'x', info: undefined });
  }).timeout(10000);

  /**
   * a text with letters outside Latin-1 takes two bytes for each character
   */
  it('should count the memory of a text', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });
    CacheUtils.set(cache, 'a', 'Ștefan');
    chai.expect(CacheUtils.getUsage(cache).size).to.equal(CacheUtils.Constants.EntrySize + 1 + 12);
  }).timeout(10000);
});
