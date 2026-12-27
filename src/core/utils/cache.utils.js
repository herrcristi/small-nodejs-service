/**
 * Cache utils: entries in the memory of the process, limited by their size and by the time since their last use
 *
 * - by their size: when a new entry does not fit, the entries that were not used for the longest time are deleted (LRU)
 * - by their time to live: an entry that was not used for this long is not given anymore; each use starts its time again,
 *   so an entry that is used often enough stays (TTL)
 *
 * a cache is made by create and given to the other functions, as the config of DbOpsUtils
 * the value of an entry is a text (the JSON of an object): its size is known, and each reader builds its own object
 *
 * the examples are about a cache of students with a time to live of 24 hours: the key 'A/jane' is jane of the school A
 */
const CommonUtils = require('./common.utils.js');

const Constants = {
  // what an entry takes besides its key and its value: its object and its place in the map (in bytes, approximate)
  EntrySize: 200,
};

const Private = {
  /**
   * the memory of a text, in bytes: one byte for each character, or two when it has a character outside Latin-1
   * example: 'Jane' -> 4, 'Ștefan' -> 12 (a letter that is two bytes in UTF-8, like 'é', counts as two too: at most
   * twice the real size)
   */
  getTextSize: (text) => {
    const bytes = Buffer.byteLength(text);
    return bytes === text.length ? bytes : text.length * 2;
  },

  /**
   * the memory of an entry, in bytes
   * example: 'A/jane', '{"id":"jane"}' -> 6 + 13 + 200 = 219
   */
  getEntrySize: (key, value) => {
    const keySize = Private.getTextSize(key);
    const valueSize = Private.getTextSize(value);
    return keySize + valueSize + Constants.EntrySize;
  },

  /**
   * if an entry was not used for the time to live of the cache
   * example: jane was last used yesterday at 10:00 -> false today at 9:59, true from 10:00
   */
  isExpired: (cache, entry) => {
    const unusedTime = CommonUtils.getDuration(entry.lastUsedAt);
    return unusedTime >= cache.ttl * 1000;
  },

  /**
   * the entry of a key, or undefined; an expired one is deleted
   */
  getEntry: (cache, key) => {
    const entry = cache.entries.get(key);
    if (!entry) {
      return undefined;
    }
    if (Private.isExpired(cache, entry)) {
      Private.deleteEntry(cache, key);
      return undefined;
    }
    return entry;
  },

  /**
   * an entry is used now: its time to live starts again, and it is the last one to be deleted when a place is needed
   * example: the entries jane, john; jane is used -> john, jane
   */
  setLastUsed: (cache, key, entry) => {
    entry.lastUsedAt = CommonUtils.getStartTime();

    // a map keeps the order in which its keys were added: added again, the key is the last one
    cache.entries.delete(key);
    cache.entries.set(key, entry);
  },

  /**
   * delete the entry of a key
   * returns true when it was there
   */
  deleteEntry: (cache, key) => {
    const entry = cache.entries.get(key);
    if (!entry) {
      return false;
    }
    cache.entries.delete(key);
    cache.size -= entry.size;
    cache.onDeleted(key, entry.info);
    return true;
  },

  /**
   * delete the entries that were not used for the longest time (the first ones), until a new entry of this size fits
   * example: the cache is full with john, jane (jane was used after john) -> john is deleted
   */
  makePlace: (cache, size) => {
    for (const key of cache.entries.keys()) {
      if (cache.size + size <= cache.maxSize) {
        return;
      }
      Private.deleteEntry(cache, key);
    }
  },
};

const Public = {
  Constants,

  /**
   * a new cache
   * limits: { maxSize, ttl }: maxSize the most that its entries take (in bytes), ttl how long an entry that is not used
   *   stays (in seconds)
   * onDeleted(key, info): called for each entry that leaves the cache (deleted, replaced, expired, no more place)
   * example: create({ maxSize: 64 * 1024 * 1024, ttl: 24 * 60 * 60 })
   */
  create: (limits, onDeleted = () => {}) => {
    return {
      maxSize: limits.maxSize,
      ttl: limits.ttl,
      onDeleted,

      // key -> { value, info, size, lastUsedAt }, in the order of their last use: the first one was not used for the
      // longest time
      entries: new Map(),

      // what all the entries take, in bytes
      size: 0,
    };
  },

  /**
   * get the entry of a key: { value, info }, or undefined; it is a use of the entry (its time to live starts again)
   */
  get: (cache, key) => {
    const entry = Private.getEntry(cache, key);
    if (!entry) {
      return undefined;
    }
    Private.setLastUsed(cache, key, entry);
    return { value: entry.value, info: entry.info };
  },

  /**
   * get only the info of the entry of a key, or undefined; it is not a use of the entry
   */
  getInfo: (cache, key) => {
    const entry = Private.getEntry(cache, key);
    return entry?.info;
  },

  /**
   * set the value (a text) and the info of a key, instead of the ones before; it is the first use of the entry
   * returns false when the entry alone is larger than the cache (then the key has no entry)
   */
  set: (cache, key, value, info) => {
    Private.deleteEntry(cache, key);

    const size = Private.getEntrySize(key, value);
    if (size > cache.maxSize) {
      return false;
    }
    Private.makePlace(cache, size);

    const entry = { value, info, size };
    Private.setLastUsed(cache, key, entry);
    cache.size += size;
    return true;
  },

  /**
   * delete the entry of a key
   * returns true when it was there
   */
  delete: (cache, key) => {
    return Private.deleteEntry(cache, key);
  },

  /**
   * delete the entries whose key starts with a text
   * example: 'A/' -> A/jane and A/john are deleted, B/emily stays
   * returns how many were deleted
   */
  deleteByPrefix: (cache, prefix) => {
    const keys = [...cache.entries.keys()].filter((key) => key.startsWith(prefix));
    keys.forEach((key) => Private.deleteEntry(cache, key));
    return keys.length;
  },

  /**
   * delete all the entries
   */
  deleteAll: (cache) => {
    const keys = [...cache.entries.keys()];
    keys.forEach((key) => Private.deleteEntry(cache, key));
  },

  /**
   * how many entries the cache has and what they take: { count, size } (size in bytes)
   */
  getUsage: (cache) => {
    return { count: cache.entries.size, size: cache.size };
  },
};

module.exports = { ...Public };
