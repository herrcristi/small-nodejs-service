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
  it('should keep, give and remove entries', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });

    // call: two entries
    chai.expect(cache.set('a', value, { count: 1 })).to.equal(true);
    chai.expect(cache.set('b', 'Jane')).to.equal(true);

    // check
    chai.expect(cache.get('a')).to.deep.equal({ value, info: { count: 1 } });
    chai.expect(cache.getInfo('a')).to.deep.equal({ count: 1 });
    chai.expect(cache.get('b')).to.deep.equal({ value: 'Jane', info: undefined });
    chai.expect(cache.get('c')).to.equal(undefined);
    chai.expect(cache.getUsage()).to.deep.equal({ count: 2, size: entrySize + CacheUtils.Constants.EntrySize + 5 });

    // call: a key again: its new value instead of the first one, not both
    cache.set('a', 'John', { count: 2 });
    chai.expect(cache.get('a')).to.deep.equal({ value: 'John', info: { count: 2 } });
    chai.expect(cache.getUsage().count).to.equal(2);

    // call: removed, one by one and all of them
    chai.expect(cache.delete('a')).to.equal(true);
    chai.expect(cache.delete('a')).to.equal(false);
    chai.expect(cache.get('a')).to.equal(undefined);
    cache.clear();
    chai.expect(cache.getUsage()).to.deep.equal({ count: 0, size: 0 });
  }).timeout(10000);

  /**
   * a full cache removes the entries that were not used for the longest time, never more than its size is kept
   */
  it('should remove the least recently used entries when it is full', async () => {
    const removed = [];
    const cache = CacheUtils.create({ maxSize: 3 * entrySize, ttl: 60 }, (key) => removed.push(key));
    ['a', 'b', 'c'].forEach((key) => cache.set(key, value));

    // call: 'a' is used, then a new entry comes: 'b' is the one not used for the longest time
    cache.get('a');
    cache.getInfo('b'); // only its info: it is not a use
    cache.set('d', value);

    // check
    chai.expect(removed).to.deep.equal(['b']);
    chai.expect(cache.get('b')).to.equal(undefined);
    chai.expect(cache.get('a').value).to.equal(value);
    chai.expect(cache.getUsage()).to.deep.equal({ count: 3, size: 3 * entrySize });

    // case: a larger entry needs the place of two
    cache.set('e', 'x'.repeat(99 + entrySize));
    chai.expect(removed).to.deep.equal(['b', 'c', 'd']);
    chai.expect(cache.getUsage()).to.deep.equal({ count: 2, size: 3 * entrySize });

    // case: larger than the whole cache: it is not kept, and neither is the older value of its key
    chai.expect(cache.set('a', 'x'.repeat(3 * entrySize))).to.equal(false);
    chai.expect(cache.get('a')).to.equal(undefined);
    chai.expect(cache.get('e')).to.not.equal(undefined);
  }).timeout(10000);

  /**
   * an entry is not given after its time to live, also when it was used all the time
   */
  it('should not give an entry that is too old', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    const removed = [];
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 }, (key, info) => removed.push([key, info]));
    cache.set('a', value, 'info of a');

    // call: used just before its end, then after it
    clock.tick(59 * 1000);
    chai.expect(cache.get('a').value).to.equal(value);
    clock.tick(1000);
    chai.expect(cache.get('a')).to.equal(undefined);

    // check: it does not take place anymore
    chai.expect(removed).to.deep.equal([['a', 'info of a']]);
    chai.expect(cache.getUsage()).to.deep.equal({ count: 0, size: 0 });
  }).timeout(10000);

  /**
   * the entries of one school are removed by the start of their key
   */
  it('should remove the entries by the start of their key', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });
    ['school1/class1', 'school1/class2', 'school10/class1'].forEach((key) => cache.set(key, 'x'));

    // call
    chai.expect(cache.deleteByPrefix('school1/')).to.equal(2);

    // check
    chai.expect(cache.getInfo('school1/class1')).to.equal(undefined);
    chai.expect(cache.get('school10/class1')).to.deep.equal({ value: 'x', info: undefined });
  }).timeout(10000);

  /**
   * a text with letters outside Latin-1 takes two bytes for each character
   */
  it('should count the memory of a text', async () => {
    const cache = CacheUtils.create({ maxSize: 10 * entrySize, ttl: 60 });
    cache.set('a', 'Ștefan');
    chai.expect(cache.getUsage().size).to.equal(CacheUtils.Constants.EntrySize + 1 + 12);
  }).timeout(10000);
});
