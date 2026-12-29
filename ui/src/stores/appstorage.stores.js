import { SMALL_AUTH_KEY, SMALL_APP_KEY } from './appkeys.stores.js';

// In-memory fallback store. This stops persisting sensitive auth tokens to memStorage
// while allowing the app to keep session state during the page lifecycle.
const memStorage = {
  [SMALL_AUTH_KEY]: null,
  [SMALL_APP_KEY]: null,

  getItem(key) {
    return this[key] || null;
  },

  setItem(key, value) {
    this[key] = value;
  },

  removeItem(key) {
    this[key] = null;
  },
};

const Store = {
  /**
   * load: the object kept under the key (no expiry here: the API decides when a session ends, and its 401 sends the
   * UI to the login; the school kept in localStorage is checked against the schools of the user at the bootstrap)
   */
  load(key, storage /* = memStorage */) {
    try {
      const raw = storage.getItem(key);
      if (!raw) {
        return null;
      }

      return JSON.parse(raw);
    } catch (e) {
      console.error(`Failed to load ${key} in store`, e);
      return null;
    }
  },

  /**
   * save
   */
  save(obj, key, storage /* = memStorage */) {
    try {
      const text = JSON.stringify(obj);
      storage.setItem(key, text);

      return obj;
    } catch (e) {
      console.error(`Failed to save ${key} in store`, e);
    }
  },

  /**
   * clear
   */
  clear(key, storage /* = memStorage */) {
    try {
      storage.removeItem(key);
    } catch (e) {
      console.error(`Failed to clear ${key} in store`, e);
    }
  },
};

export const localAuthStore = {
  load() {
    return Store.load(SMALL_AUTH_KEY, memStorage);
  },

  save(obj) {
    const payload = {
      raw: obj.raw || obj || null,
    };
    return Store.save(payload, SMALL_AUTH_KEY, memStorage);
  },

  clear() {
    Store.clear(SMALL_AUTH_KEY, memStorage);
  },
};

export const localAppStore = {
  /**
   * load
   */
  load() {
    let r = Store.load(SMALL_APP_KEY, memStorage);

    // load tenantID from local storage
    const localData = Store.load(SMALL_APP_KEY, localStorage);
    if (localData) {
      r = { ...r, ...localData };
    }

    return r;
  },

  /**
   * save
   */
  save(obj) {
    const payload = {
      tenantID: obj.tenantID || null,
      rolesPermissions: obj.rolesPermissions || null,
    };
    Store.save(payload, SMALL_APP_KEY, memStorage);

    // persist tenantID to localStorage for F5 refresh recovery
    // (validated on bootstrap to ensure it's still in user's schools)
    const payloadForLocal = {
      tenantID: obj.tenantID || null,
    };
    Store.save(payloadForLocal, SMALL_APP_KEY, localStorage);
  },

  /**
   * saveTenant
   */
  saveTenant(tenantID, rolesPermissions) {
    try {
      let payload = this.load() || {};
      payload = {
        ...payload,
        tenantID: tenantID || null,
        rolesPermissions: rolesPermissions || null,
      };

      this.save(payload);
    } catch (e) {
      console.error('Failed to save tenant in memory store', e);
    }
  },

  /**
   * clear
   */
  clear() {
    Store.clear(SMALL_APP_KEY, memStorage);

    // clear tenantID from localStorage on logout
    Store.clear(SMALL_APP_KEY, localStorage);
  },
};
