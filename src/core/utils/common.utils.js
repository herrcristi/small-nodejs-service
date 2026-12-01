/**
 * Common utils
 */
const crypto = require('crypto');
const _ = require('lodash');

const ValidationUtils = require('./validation.utils.js');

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
   * is debug
   */
  isDebug: () => {
    return ['dev', 'test', 'development'].includes(process.env.NODE_ENV);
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
   * hash string using a salt
   */
  getHash: (string, salt) => {
    return crypto.scryptSync(string, salt, 64).toString('hex');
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
   * stringify a regexp
   */
  stringifyFilter: (key, value) => {
    return value instanceof RegExp ? value.toString() : value;
  },

  /**
   * get validation error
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
   * get projected object
   */
  getProjectedObj: (obj, projection) => {
    if (obj === undefined) {
      return undefined;
    }
    if (obj === null) {
      return null;
    }

    let objProjected = {};

    for (const field in projection) {
      // TODO split obj[field] by .
      if (projection[field] && obj[field] !== undefined) {
        objProjected[field] = obj[field];
      }
    }

    return objProjected;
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
    for (const name of field.split('.')) {
      values = values.flatMap((value) => value?.[name] ?? []);
    }
    return values;
  },

  /**
   * get the values that are in all the lists (each one once)
   * example: getCommonValues([['a', 'b', 'c'], ['b', 'c', 'd'], ['c', 'd']]) returns ['c']
   */
  getCommonValues: (lists) => {
    // each value that is in all the lists so far, with the position of the last list that has it
    const common = new Map();
    for (const [position, list] of lists.entries()) {
      // the first list gives the values, the next lists only mark the ones that they have too
      for (const value of list) {
        if (position === 0 || common.has(value)) {
          common.set(value, position);
        }
      }

      // remove the values that this list does not have
      // example: after the second list, 'b' and 'c' are marked with 1 and 'a' still has 0, so 'a' is removed
      for (const [value, lastPosition] of common) {
        if (lastPosition !== position) {
          common.delete(value);
        }
      }
    }
    return [...common.keys()];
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

module.exports = { ...Public };
