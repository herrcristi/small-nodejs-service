/**
 * Cache utils: entries kept in the memory of the process, limited by their size and by their age
 *
 * - by their size: when a new entry does not fit, the entries that were not used for the longest time are removed (LRU)
 * - by their age: an entry older than the time to live is not given anymore, however often it is used (TTL)
 *
 * the value of an entry is a text (the JSON of an object): its size is known, and each reader builds its own object
 */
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
};

const Public = {
  Constants,

  /**
   * a new cache
   * limits: { maxSize, ttl }: maxSize the most that its entries take (in bytes), ttl how long an entry is kept (in
   *   seconds)
   * onRemoved(key, info): called for each entry that leaves the cache (removed, replaced, too old, no more place)
   * example: create({ maxSize: 64 * 1024 * 1024, ttl: 24 * 60 * 60 })
   */
  create: (limits, onRemoved = () => {}) => {
    const { maxSize, ttl } = limits;

    // key -> { value, info, size, storedAt }; a map keeps the order of its keys: the first one was not used for the
    // longest time (an entry that is used is put again at the end)
    const entries = new Map();
    let totalSize = 0;

    /**
     * remove an entry
     * returns true when it was there
     */
    const remove = (key) => {
      const entry = entries.get(key);
      if (!entry) {
        return false;
      }
      entries.delete(key);
      totalSize -= entry.size;
      onRemoved(key, entry.info);
      return true;
    };

    /**
     * an entry that is not too old; one that is too old is removed (the time does not follow the clock of the machine)
     */
    const find = (key) => {
      const entry = entries.get(key);
      if (!entry) {
        return undefined;
      }
      if (performance.now() - entry.storedAt >= ttl * 1000) {
        remove(key);
        return undefined;
      }
      return entry;
    };

    return {
      /**
       * the entry of a key, which is now the last used one: { value, info }, or undefined
       */
      get: (key) => {
        const entry = find(key);
        if (!entry) {
          return undefined;
        }
        entries.delete(key);
        entries.set(key, entry);
        return { value: entry.value, info: entry.info };
      },

      /**
       * the info of the entry of a key (its place does not change), or undefined
       */
      getInfo: (key) => {
        return find(key)?.info;
      },

      /**
       * keep a value (a text) and its info under a key, instead of the one before; the entries that were not used for
       * the longest time are removed until it fits
       * returns false when the value alone is larger than the cache (nothing is kept under the key)
       */
      set: (key, value, info) => {
        remove(key);
        const size = Private.getTextSize(key) + Private.getTextSize(value) + Constants.EntrySize;
        if (size > maxSize) {
          return false;
        }

        while (totalSize + size > maxSize) {
          const [oldestKey] = entries.keys();
          remove(oldestKey);
        }
        entries.set(key, { value, info, size, storedAt: performance.now() });
        totalSize += size;
        return true;
      },

      /**
       * remove the entry of a key; returns true when it was there
       */
      delete: remove,

      /**
       * remove the entries whose key starts with a text: 'school1/' -> school1/class1, school1/class2
       * returns how many were removed
       */
      deleteByPrefix: (prefix) => {
        const keys = [...entries.keys()].filter((key) => key.startsWith(prefix));
        keys.forEach(remove);
        return keys.length;
      },

      /**
       * remove all the entries
       */
      clear: () => {
        const keys = [...entries.keys()];
        keys.forEach(remove);
      },

      /**
       * how many entries it has and what they take: { count, size } (size in bytes)
       */
      getUsage: () => ({ count: entries.size, size: totalSize }),
    };
  },
};

module.exports = { ...Public };
