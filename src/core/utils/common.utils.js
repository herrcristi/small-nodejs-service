/**
 * Common utils
 */
const crypto = require('crypto');
const { isDeepStrictEqual, promisify } = require('util');
const _ = require('lodash');

const ValidationUtils = require('./validation.utils.js');

const Constants = {
  // the most items of a list that are logged, a longer one is logged only with ids (stringifyList)
  MaxLoggedItems: 20,
};

const Private = {
  // the debug mode: set by the application at its start (setDebug), off until then
  Debug: false,

  // the hash of a string in a thread of node, not in the one that answers the requests
  scrypt: promisify(crypto.scrypt),

  /**
   * a plain object (not a list, not null), the only value whose fields a projection can pick
   */
  isPlainObject: (value) => {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  },

  /**
   * add the value of one field of a projection to the projected object, as MongoDB does: a name with dots is a field
   * inside an object ('user.id': the id of the user) or inside each object of a list ('groups.id': the id of each group)
   * source: the object; path: the names of the field ('user.id' -> ['user', 'id']); target: the projected object
   * example: { user: { id: 'u1', name: 'Jane' } }, ['user', 'id'] -> target { user: { id: 'u1' } }
   * example: { groups: [{ id: 'g1', name: 'A' }, 'x'] }, ['groups', 'id'] -> target { groups: [{ id: 'g1' }] }
   * a field that is missing, or inside a value that is not an object, adds nothing (the object that has it stays, empty)
   */
  addProjectedField: (source, path, target) => {
    const [field, ...innerPath] = path;
    const value = source[field];
    if (value === undefined) {
      return;
    }

    // the last name: the whole value
    if (!innerPath.length) {
      target[field] = value;
      return;
    }

    // the whole value is projected already (the projection has 'user' and 'user.id'): nothing more to add
    if (target[field] === value) {
      return;
    }

    // a list: the field in each of its objects (another field of the projection may have built them already)
    if (Array.isArray(value)) {
      const objects = value.filter(Private.isPlainObject);
      if (!Array.isArray(target[field])) {
        target[field] = objects.map(() => ({}));
      }

      objects.forEach((item, index) => Private.addProjectedField(item, innerPath, target[field][index]));
      return;
    }

    // an object: the field inside it
    if (Private.isPlainObject(value)) {
      if (!Private.isPlainObject(target[field])) {
        target[field] = {};
      }

      Private.addProjectedField(value, innerPath, target[field]);
    }
  },

  /**
   * remove the field of a path from an object (the object is changed), also from each object of a list
   * example: { groups: [{ id: 'g1', name: 'A' }] }, ['groups', 'name'] -> { groups: [{ id: 'g1' }] }
   */
  removeProjectedField: (source, path) => {
    if (Array.isArray(source)) {
      source.forEach((item) => Private.removeProjectedField(item, path));
      return;
    }

    if (!Private.isPlainObject(source)) {
      return;
    }

    const [field, ...innerPath] = path;
    if (!innerPath.length) {
      delete source[field];
      return;
    }

    Private.removeProjectedField(source[field], innerPath);
  },
};

const Public = {
  /**
   * sleep
   */
  sleep: async (ms) => {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },

  /**
   * the moment from which a duration is measured (getDuration); it is not the time of the clock, which can be set back (or
   * forward) while something is measured
   */
  getStartTime: () => {
    return performance.now();
  },

  /**
   * the duration from a moment (getStartTime), in milliseconds
   */
  getDuration: (startTime) => {
    return Math.round(performance.now() - startTime);
  },

  /**
   * debug mode, only on a development machine: no rate limits, no https, the details of the errors in the answers, the
   * example secrets accepted; the application sets it at its start (setDebug), it is off otherwise (NODE_ENV does not
   * turn it on)
   */
  isDebug: () => {
    return Private.Debug;
  },

  /**
   * set the debug mode (the application, from its settings, at its start): true turns it on, any other value off
   */
  setDebug: (debug) => {
    Private.Debug = debug === true;
  },

  /**
   * uuid
   */
  uuid: () => {
    return crypto.randomUUID();
  },

  uuidc: () => {
    // compact uppercase uuid
    return crypto.randomUUID().toUpperCase().replaceAll('-', '');
  },

  /**
   * capitalize
   */
  capitalize: (string) => {
    return string.charAt(0).toUpperCase() + string.slice(1);
  },

  /**
   * random bytes
   */
  getRandomBytes: (bytes = 32) => {
    return crypto.randomBytes(bytes);
  },

  /**
   * hash string using a salt: slow on purpose (about 30 ms of the processor), the other requests are answered meanwhile;
   * many at the same time are run through a queue (QueueUtils)
   */
  getHash: async (string, salt) => {
    const hash = await Private.scrypt(string, salt, 64);
    return hash.toString('hex');
  },

  /**
   * encrypt
   * pasword must be 256 bits (32 characters)
   * iv For AES, this is always 16
   */
  encrypt: (data, password, iv = crypto.randomBytes(16)) => {
    const key = Buffer.from(password);
    let cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    let encrypted = cipher.update(data);
    encrypted = Buffer.concat([encrypted, cipher.final()]);
    return { status: 200, value: Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString('hex') };
  },

  /**
   * decrypt
   * pasword must be 256 bits (32 characters)
   */
  decrypt: (encryptedHex, password) => {
    try {
      let encrypted = Buffer.from(encryptedHex, 'hex');

      const iv = Uint8Array.prototype.slice.call(encrypted, 0, 16);
      const encryptedMessage = Uint8Array.prototype.slice.call(encrypted, 16, -16);
      const authTag = Uint8Array.prototype.slice.call(encrypted, -16);

      const key = Buffer.from(password);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      decipher.setAuthTag(authTag);
      let data = decipher.update(encryptedMessage);
      data = Buffer.concat([data, decipher.final()]);
      return { status: 200, value: data.toString() };
    } catch (e) {
      return { status: 401, error: { message: e.message, error: e } };
    }
  },

  /**
   * stringify a regexp, and only the first items of a long list (the replacer of JSON.stringify, for a log)
   */
  stringifyFilter: (key, value) => {
    return value instanceof RegExp ? value.toString() : Public.stringifyList(key, value);
  },

  /**
   * stringify a long list only with the ids of its first items and how many more there are, at any depth (the replacer
   * of JSON.stringify, for a log): an object can have thousands of others in it, a log does not grow with them
   * example: a group with 1000 students, with MaxLoggedItems 20
   *   { id: 'chess', students: [{ id: 'jane', user: { ... } }, ...] }
   *   returns { id: 'chess', students: ['jane', ..., '... and 980 more'] }
   */
  stringifyList: (key, value) => {
    const { MaxLoggedItems } = Constants;
    if (!Array.isArray(value) || value.length <= MaxLoggedItems) {
      return value;
    }

    const ids = value.slice(0, MaxLoggedItems).map((item) => item?.id || item); // an item without an id stays as it is
    return [...ids, `... and ${value.length - MaxLoggedItems} more`];
  },

  /**
   * get validation error
   * objInfo: { ... } the object that is not valid
   */
  getSchemaValidationError: (v, objInfo, _ctx) => {
    const error = `Failed to validate schema. Error: ${_.get(v, 'error.details[0].message')}`;
    console.log(
      `\nFailed to validate schema: ${JSON.stringify(
        Public.protectData(objInfo),
        Public.stringifyFilter,
        2
      )}. Error: ${error}`
    );

    return { status: 400, error: { message: error, error: new Error(error) } };
  },

  /**
   * split array in chunks
   * 0 -> [1, 2, 3] -> [ [1, 2, 3] ]
   * 1 -> [1, 2, 3] -> [ [1], [2], [3] ]
   * 2 -> [1, 2, 3] -> [ [1, 2], [3] ]
   */
  getChunks: (array, chunkSize) => {
    if (!array.length) {
      return [];
    }

    if (chunkSize === 0) {
      return [array];
    }

    let chunks = [];
    let currentChunk = [];
    for (const elem of array) {
      if (currentChunk.length === 0) {
        chunks.push(currentChunk);
      }

      currentChunk.push(elem);

      if (currentChunk.length === chunkSize) {
        currentChunk = [];
      }
    }

    return chunks;
  },

  /**
   * hide sensitive data
   */
  protectData: (obj) => {
    if (obj === undefined) {
      return undefined;
    }
    if (obj === null) {
      return null;
    }

    let newObj = { ...obj };

    for (const field of ['password', 'salt', 'newPassword', 'oldPassword', 'cookie', 'x-s2s-token', 'token']) {
      if (newObj[field]) {
        newObj[field] = '***';
      }
    }

    for (const field of ['set', 'body', 'headers']) {
      if (newObj[field]) {
        newObj[field] = Public.protectData(newObj[field]);
      }
    }

    return newObj;
  },

  /**
   * the object with only the fields of a projection (the fields with 1), as MongoDB projects it: a name with dots is a
   * field inside an object or inside each object of a list
   * example: { id: 'p1', name: 'Jane', password: 'x' }, { id: 1, name: 1, password: 0 } -> { id: 'p1', name: 'Jane' }
   * example: { id: 's1', user: { id: 'u1', email: 'e' } }, { id: 1, 'user.id': 1 } -> { id: 's1', user: { id: 'u1' } }
   * undefined and null are returned as they are
   */
  getProjectedObj: (obj, projection) => {
    if (obj === undefined) {
      return undefined;
    }
    if (obj === null) {
      return null;
    }

    const objProjected = {};
    for (const field in projection) {
      if (projection[field]) {
        Private.addProjectedField(obj, field.split('.'), objProjected);
      }
    }

    return objProjected;
  },

  /**
   * apply a projection to an object in memory, with the same result as a read of the database with this projection; unlike
   * getProjectedObj, a projection without a field to keep gives the whole object, without the fields it leaves out
   * example: { id: 'p1', name: 'Jane', user: { id: 'u1', email: 'e' } }
   *   { _id: 0, id: 1 } -> { id: 'p1' }
   *   { _id: 0, 'user.email': 0 } -> { id: 'p1', name: 'Jane', user: { id: 'u1' } }
   *   {} or null -> the whole object
   * the object may be changed (the fields left out are removed from it): the caller gives its own one
   */
  applyProjection: (obj, projection) => {
    const fields = Object.keys(projection || {});
    const hasFieldToKeep = fields.some((field) => projection[field]);
    if (hasFieldToKeep) {
      return Public.getProjectedObj(obj, projection);
    }

    fields.forEach((field) => Private.removeProjectedField(obj, field.split('.')));
    return obj;
  },

  /**
   * if two values are the same (objects, lists, ...), whatever the order of the fields of an object
   * options: { ignoredFields? } the fields that may be different, at any depth
   * example: only modifiedCount is different
   *   obj:      { id: 'A', modifiedCount: 4, students: [{ id: 'jane', modifiedCount: 1 }] }
   *   otherObj: { id: 'A', modifiedCount: 5, students: [{ id: 'jane', modifiedCount: 2 }] }
   *   returns false, and with { ignoredFields: ['modifiedCount'] } true
   */
  isSame: (obj, otherObj, options) => {
    const ignoredFields = options?.ignoredFields || [];
    if (!ignoredFields.length) {
      return isDeepStrictEqual(obj, otherObj);
    }

    // two lists: each element
    if (Array.isArray(obj) && Array.isArray(otherObj)) {
      return obj.length === otherObj.length && obj.every((element, i) => Public.isSame(element, otherObj[i], options));
    }

    // a string, a number, a date, a list and an object, ...
    const areObjects = Private.isPlainObject(obj) && Private.isPlainObject(otherObj);
    const isDate = obj instanceof Date || otherObj instanceof Date;
    if (!areObjects || isDate) {
      return isDeepStrictEqual(obj, otherObj);
    }

    // two objects: the same fields, except the ignored ones, and each one with the same value
    const fields = Object.keys(obj).filter((field) => !ignoredFields.includes(field));
    const otherFields = Object.keys(otherObj).filter((field) => !ignoredFields.includes(field));
    if (fields.length !== otherFields.length) {
      return false;
    }

    return fields.every(
      (field) => Object.hasOwn(otherObj, field) && Public.isSame(obj[field], otherObj[field], options)
    );
  },

  /**
   * convert obj to patch
   * { "a": { "b":1 } } to { "a.b": 1 }
   */
  obj2patch: (obj) => {
    if (Array.isArray(obj) || typeof obj !== 'object') {
      return obj;
    }

    let r = {};
    for (const key in obj) {
      const val = obj[key];
      const newVal = Public.obj2patch(val);

      if (Array.isArray(newVal) || typeof newVal !== 'object') {
        r[key] = newVal;
      } else {
        for (const innerKey in newVal) {
          r[`${key}.${innerKey}`] = newVal[innerKey];
        }
      }
    }

    return r;
  },

  /**
   * convert patch to obj
   * { "a.b": 1 } to { "a": { "b":1 } }
   */
  patch2obj: (obj) => {
    if (Array.isArray(obj) || typeof obj !== 'object') {
      return obj;
    }

    let r = {};
    for (const key in obj) {
      const val = obj[key];

      // split key
      const multiKeys = key.split('.');

      // never build an object with a key that changes the prototype
      if (multiKeys.some((item) => ValidationUtils.ForbiddenKeys.has(item))) {
        continue;
      }

      let p = r;
      for (let i = 0; i < multiKeys.length - 1; ++i) {
        const keySegment = multiKeys[i];

        const valSegm = p[keySegment];
        if (!valSegm || Array.isArray(valSegm) || typeof valSegm !== 'object') {
          p[keySegment] = {};
        }

        p = p[keySegment];
      }

      // add last key segment with value
      const lastKeySegment = multiKeys[multiKeys.length - 1];
      p[lastKeySegment] = Public.patch2obj(val);
    }

    return r;
  },

  /**
   * has conflicting members (if same member appear in multiple fields) used by patch
   * ex: [{ field1 }, {field2 }, { field3 }, { field4 }]
   */
  hasCommonFields: (objs) => {
    if (!Array.isArray(objs)) {
      return false;
    }

    let fieldsMap = {};
    for (const currentObj of objs) {
      for (const field of Object.keys(currentObj)) {
        if (fieldsMap[field]) {
          return true;
        }

        fieldsMap[field] = 1;
      }
    }

    return false;
  },

  /**
   * get the values of a field of an object, the field can go through lists
   * example: obj is { name: 'Math', groups: [groupA, groupB] }
   *   groupA is { id: 'A', students: [{ id: 'jane' }, { id: 'john' }] }
   *   groupB is { id: 'B', students: [{ id: 'mary' }] }
   *   getValues(obj, 'name') returns ['Math']
   *   getValues(obj, 'groups.id') returns ['A', 'B']
   *   getValues(obj, 'groups.students.id') returns ['jane', 'john', 'mary']
   *   getValues(obj, 'professors.id') returns [] (the object does not have the field)
   */
  getValues: (obj, field) => {
    // go one name deeper at each step, from all the values found so far (the items of a list are separate values)
    // example, 'groups.students.id':
    //   at the start, the values are [obj]
    //   after 'groups', the values are its 2 groups: [groupA, groupB]
    //   after 'students', the values are the students of these groups: [{ id: 'jane' }, { id: 'john' }, { id: 'mary' }]
    //   after 'id', the values are the ids of these students: ['jane', 'john', 'mary']
    let values = [obj];
    const names = field.split('.');
    for (const name of names) {
      values = values.flatMap((value) => value?.[name] ?? []);
    }

    return values;
  },

  /**
   * remove a field from an object (the object is changed), the field can be inside other objects
   * example: obj is { id: 'john', user: { name: 'John', email: 'john@test.test' } }
   *   after removeField(obj, 'user.email'), obj is { id: 'john', user: { name: 'John' } }
   */
  removeField: (obj, field) => {
    // example, 'user.email': the owner of the field is obj.user, the name to delete from it is 'email'
    const ownerNames = field.split('.');
    const lastName = ownerNames.pop();

    // go to the owner of the field; the object does not have it: nothing to remove
    let owner = obj;
    for (const name of ownerNames) {
      if (!owner || !Object.hasOwn(owner, name)) {
        return;
      }

      owner = owner[name];
    }

    if (owner) {
      delete owner[lastName];
    }
  },

  /**
   * get log for error
   */
  getLogError: (e) => {
    if (e?.stack) {
      return e.stack;
    }
    if (typeof e === 'string') {
      return e;
    }
    if (typeof e?.message === 'string') {
      return e.message;
    }

    return JSON.stringify(e);
  },
};

module.exports = { ...Public, Constants };
