/**
 * Database operation utils
 *
 * config: { serviceName, collection, maxTimeMS }; every database call carries the time limit of its config
 * (maxTimeMS, in milliseconds, given by the application): the server stops a call that runs longer and the request
 * answers 503
 */
const { BSON } = require('mongodb');

const CommonUtils = require('./common.utils.js');
const DbOpsArrayUtils = require('./db-ops.array.utils.js');
const TranslationsUtils = require('./translations.utils.js');

const Constants = {
  // the options of a read that must see the writes just done: the reads go to the secondaries (the readPreference of
  // the client), which may not have a write yet; the primary has every acknowledged write
  // used by a read after a write that returned no object (updateMany, a conditional write that matched nothing) and by
  // the notifications, which are handled inside the request that wrote the change
  // (the object of a write that returns it, put / patch / delete, is its result: it is never read again)
  // the readPreference of such a read, in the options built by the caller ({ readPreference: ReadPrimary }); the other
  // reads give none (the one of the client)
  ReadPrimary: 'primary',

  // how many objects are read at once by a work on very many of them (enumAll): 1000 at a time are as fast as 5000, need
  // less memory, and the other requests are answered between them
  ChunkSize: 1000,

  // how many objects are updated at once, when the objects themselves are not read (updateManyInChunks)
  IDsChunkSize: 5000,

  // how many ids are read at once (getIDs), about 2 MB
  MaxIDs: 40 * 1000,

  // how many references one update has at most (putManyReferences): with more of them it is slower for each one
  MaxUpdateObjs: 100,

  // how large such an update is at most: the database takes 16 MB, and some objects are large, like a group with all
  // its students
  MaxUpdateSize: 8 * 1024 * 1024,
};

const Utils = {
  /**
   * error: every failed answer of a database call
   * msgOrException: a message (a string), or the exception that was caught (its message, and the exception itself)
   */
  error: (status, msgOrException, time, _ctx) => {
    const isMessage = typeof msgOrException === 'string';
    const message = isMessage ? msgOrException : msgOrException.message;
    const error = isMessage ? new Error(msgOrException) : msgOrException;

    return {
      status,
      error: { message, error },
      time: CommonUtils.getDuration(time) /*milliseconds*/,
    };
  },

  // the error code of MongoDB for a value that is already used in a unique index
  DuplicateKeyCode: 11000,

  // the error of the driver when no connection of the pool is free in time (the waitQueueTimeoutMS of the pool)
  WaitQueueTimeoutName: 'MongoWaitQueueTimeoutError',

  // the error code of MongoDB for a call stopped by its time limit (maxTimeMS), also when a write waited too long for
  // the replicas (then the write may be done on the primary)
  MaxTimeExpiredCode: 50,

  exception: (e, time, _ctx) => {
    // a value that must be unique is already used (a unique index): a conflict the user can fix, with the fields of
    // the index (not the text of the driver, which names the collection and the value)
    if (e?.code === Utils.DuplicateKeyCode) {
      const fields = Object.keys(e.keyPattern || {}).join(', ') || 'value';
      console.log(`\nDB Calling: duplicate key: ${e.message}`);
      return Utils.error(409, `"${fields}" is already used`, time, _ctx);
    }

    // the database is busy (every connection of the pool is used): the request can be sent again later (503), it does
    // not wait for ever
    if (e?.name === Utils.WaitQueueTimeoutName) {
      console.log(`\nDB Calling: no free connection: ${e.message}`);
      return Utils.error(503, 'No free database connection in time', time, _ctx);
    }

    // the database call ran longer than its time limit: the server stopped it (503, as above)
    if (e?.code === Utils.MaxTimeExpiredCode) {
      console.log(`\nDB Calling: time limit: ${e.message}`);
      return Utils.error(503, 'The database call ran longer than its time limit', time, _ctx);
    }

    return Utils.error(500, e, time, _ctx);
  },

  /**
   * get the ids of the objects of a filter, in the order of the id, MaxIDs at most
   * only the ids are read, from an index, and not the objects (they can be very many, and large): a reference that many
   * objects can have has an index together with the id ({ 'classes.id': 1, id: 1 }, see the database file of a service);
   * a condition on another field makes the database read the objects too
   * config: { collection }
   * filter: a filter of the database ({ 'classes.id': 'math' })
   * readOptions: { readPreference?, maxTimeMS }
   * returns [ids], empty when there is none
   * it throws what the database throws
   */
  getIDs: async (config, filter, readOptions) => {
    const values = await config.collection
      .find(filter, readOptions)
      .project({ _id: 0, id: 1 })
      .sort({ id: 1 })
      .limit(Constants.MaxIDs)
      .toArray();
    return values.map((value) => value.id);
  },

  /**
   * get the filter of the next ids: the ones after the last id that was read
   * lastID: null the first time
   * example: the students of the class math, the last id was 'jane'
   *   returns { $and: [{ 'classes.id': 'math' }, { id: { $gt: 'jane' } }] }
   */
  getNextFilter: (filter, lastID) => {
    return lastID ? { $and: [filter, { id: { $gt: lastID } }] } : filter;
  },

  /**
   * update all the objects of a filter, IDsChunkSize at a time: the ids of all of them can be too many for one update (a
   * command of the database has 16 MB at most, about 340000 ids)
   * config: { collection, maxTimeMS }
   * filter: the objects to change, update, arrayFilters: the change (updateMany of the database)
   * options: { withoutIDs? } the ids of the objects are not returned: the ones of 1 million objects take 56 MB
   * returns { value: count of the changed objects, foundCount: count of the objects of the filter, ids: their ids }
   * it throws what the database throws
   */
  updateManyInChunks: async (config, filter, update, arrayFilters, options = null) => {
    // on the primary: the objects written just before in the same request are found
    const { maxTimeMS } = config;
    const readOptions = { readPreference: Constants.ReadPrimary, maxTimeMS };

    let value = 0;
    let foundCount = 0;
    const allIDs = [];
    let nextIDs = [];
    do {
      // 1. the next ids, the ones after the last id
      const nextFilter = Utils.getNextFilter(filter, nextIDs.at(-1));
      nextIDs = await Utils.getIDs(config, nextFilter, readOptions);

      // 2. update their objects, IDsChunkSize at a time
      const chunks = CommonUtils.getChunks(nextIDs, Constants.IDsChunkSize);
      for (const ids of chunks) {
        // the filter is checked again by the write: an object that was changed meanwhile is not overwritten
        const idsFilter = { $and: [filter, { id: { $in: ids } }] };
        const r = await config.collection.updateMany(idsFilter, update, { arrayFilters, maxTimeMS });
        value += r.modifiedCount;
      }

      // 3. keep the ids only for a caller that needs them
      foundCount += nextIDs.length;
      if (!options?.withoutIDs) {
        nextIDs.forEach((id) => allIDs.push(id));
      }

      // 4. fewer than MaxIDs were read: they were the last ones
    } while (nextIDs.length === Constants.MaxIDs);

    return options?.withoutIDs ? { value, foundCount } : { value, foundCount, ids: allIDs };
  },

  /**
   * a write that matched nothing: without an extra filter the object does not exist (404); with an extra filter the
   * object may exist and not match it (409: it was changed by somebody else, like a status that is not pending anymore)
   */
  notMatched: async (config, objID, extraFilter, time, _ctx) => {
    if (!extraFilter) {
      return Utils.error(404, `Not found ${objID}`, time, _ctx);
    }

    // the write was done on the primary: its answer is read there too
    const count = await config.collection.countDocuments(
      { id: objID },
      { limit: 1, readPreference: Constants.ReadPrimary, maxTimeMS: config.maxTimeMS }
    );
    if (!count) {
      return Utils.error(404, `Not found ${objID}`, time, _ctx);
    }

    return Utils.error(409, `Not changed ${objID}: it does not match the filter`, time, _ctx);
  },

  /**
   * get references fields (filter and update) to be used in updateMany
   * objInfo: { id, ... } the referenced object
   */
  getReferencesUpdateMany: (referenceFieldName, objInfo, _ctx) => {
    // examples of fieldName:
    // user, schools[], schedules[].location, etc

    // process fields in reverse order
    const fields = referenceFieldName.split('.').reverse();

    const filterFields = ['id'];
    const updateFields = [];
    const arrayFilters = [];

    for (const field of fields) {
      const isArray = field.includes('[]');
      if (isArray) {
        const fieldSimple = field.replace('[]', '');
        filterFields.push(fieldSimple);
        updateFields.push(`${fieldSimple}.$[${fieldSimple}]`);

        const arrayFieldName = [...filterFields].reverse().join('.');
        arrayFilters.push({ [arrayFieldName]: objInfo.id });
      } else {
        filterFields.push(field);
        updateFields.push(field);
      }
    }

    filterFields.reverse();
    updateFields.reverse();
    arrayFilters.reverse();

    return {
      filterField: filterFields.join('.'),
      updateField: updateFields.join('.'),
      arrayFilters,
    };
  },

  /**
   * the filter of one object to update: the fields under prefix hold an older version of the notified object, the same
   * object (the same createdTimestamp) with a smaller or missing modifiedCount, or an object with the same id that was
   * created again (another createdTimestamp, or none); only these objects are updated, so a change that comes back
   * through a cycle of notifications, or a late notification of an older change, changes nothing
   * prefix: '' (the object itself, inside $elemMatch) or its path ('user', 'schools', 'schedules.location')
   * objInfo: { id, modifiedCount, createdTimestamp?, ... } the notified object
   */
  getFilterForOneObjectToUpdate: (prefix, objInfo) => {
    const field = (name) => (prefix ? `${prefix}.${name}` : name);
    const olderCount = { $not: { $gte: objInfo.modifiedCount } };
    if (typeof objInfo.createdTimestamp !== 'string') {
      return { [field('modifiedCount')]: olderCount };
    }

    const sameObject = { [field('createdTimestamp')]: objInfo.createdTimestamp, [field('modifiedCount')]: olderCount };
    const createdAgain = { [field('createdTimestamp')]: { $ne: objInfo.createdTimestamp } };
    return { $or: [sameObject, createdAgain] };
  },

  /**
   * a filter moved under a prefix: { id } -> { 'user.id' }, also inside $or
   */
  prefixFilter: (filter, prefix) => {
    const prefixed = {};
    for (const key in filter) {
      if (key === '$or') {
        prefixed.$or = filter.$or.map((condition) => Utils.prefixFilter(condition, prefix));
        continue;
      }

      prefixed[`${prefix}.${key}`] = filter[key];
    }

    return prefixed;
  },

  /**
   * the filter of the objects to update: the ones that hold an older version of the notified object (see
   * getFilterForOneObjectToUpdate)
   * user -> { 'user.id': id, $or: [ { 'user.createdTimestamp': c, 'user.modifiedCount': older }, ... ] }
   * students[] -> { students: { $elemMatch: { id, $or: [...] } } }
   * schedules[].location -> { schedules: { $elemMatch: { 'location.id': id, $or: [ ...'location.' fields ] } } }
   * objInfo: { id, modifiedCount, createdTimestamp?, ... } the notified object
   */
  getFilterForObjectsToUpdate: (fieldName, objInfo) => {
    // from the notified object to the object that holds it
    const segments = fieldName.split('.').reverse();
    const objectFilter = Utils.getFilterForOneObjectToUpdate('', objInfo);
    let filter = { id: objInfo.id, ...objectFilter };
    for (const segment of segments) {
      const field = segment.replace('[]', '');
      if (segment.endsWith('[]')) {
        filter = { [field]: { $elemMatch: filter } };
        continue;
      }

      filter = Utils.prefixFilter(filter, field);
    }

    return filter;
  },

  /**
   * split the referenced objects of an update (getOlderReferencesUpdate) in parts of MaxUpdateObjs objects and
   * MaxUpdateSize bytes at most; an object that is larger than it is alone in its part
   * returns [[objects]], empty without objects
   */
  getUpdateChunks: (objs) => {
    const chunks = [];
    let chunkSize = 0;
    for (const obj of objs) {
      const size = BSON.calculateObjectSize(obj);
      const chunk = chunks.at(-1);
      if (!chunk || chunk.length === Constants.MaxUpdateObjs || chunkSize + size > Constants.MaxUpdateSize) {
        chunks.push([obj]);
        chunkSize = size;
        continue;
      }

      chunk.push(obj);
      chunkSize += size;
    }

    return chunks;
  },

  /**
   * get the update of the older references to some objects, in a list at the top of the objects that have them
   * fieldName: the list (groups)
   * objsInfo: the referenced objects, with their modifiedCount
   * returns { filter, update, arrayFilters } (updateMany of the database)
   */
  getOlderReferencesUpdate: (fieldName, objsInfo) => {
    // one update for all of them, so an object is written once, also when many of its references are older
    // example: the groups A and B
    //   filter:       { groups: { $elemMatch: { id: { $in: ['A', 'B'] }, $or: [an older A, an older B] } } }
    //   update:       { $set: { 'groups.$[ref0]': { id: 'A', name: 'Chess' }, 'groups.$[ref1]': { id: 'B', ... } } }
    //   arrayFilters: [an older A (ref0), an older B (ref1)]
    const ids = objsInfo.map((objInfo) => objInfo.id);
    const olderFilters = [];
    const setObj = {};
    const arrayFilters = [];
    for (const [index, objInfo] of objsInfo.entries()) {
      const refName = `ref${index}`;
      olderFilters.push({ id: objInfo.id, ...Utils.getFilterForOneObjectToUpdate('', objInfo) });
      setObj[`${fieldName}.$[${refName}]`] = objInfo;
      arrayFilters.push({ [`${refName}.id`]: objInfo.id, ...Utils.getFilterForOneObjectToUpdate(refName, objInfo) });
    }

    // the ids are first: in a long list only these references are compared with the older ones
    return {
      filter: { [fieldName]: { $elemMatch: { id: { $in: ids }, $or: olderFilters } } },
      update: { $set: setObj },
      arrayFilters,
    };
  },

  /**
   * the array filters of the objects to update in arrays (see getReferencesUpdateMany): only the older versions of the
   * notified object
   * [ { 'schedules.location.id': id } ] -> [ { 'schedules.location.id': id, $or: [ ...'schedules.location.' fields ] } ]
   * objInfo: { id, modifiedCount, createdTimestamp?, ... } the notified object
   */
  getArrayFiltersForObjectsToUpdate: (arrayFilters, objInfo) => {
    return arrayFilters.map((arrayFilter) => {
      const idKey = Object.keys(arrayFilter)[0]; // schedules.location.id
      const objectPrefix = idKey.replace(/\.id$/, ''); // schedules.location
      return { ...arrayFilter, ...Utils.getFilterForOneObjectToUpdate(objectPrefix, objInfo) };
    });
  },
};

const Public = {
  Constants,

  /**
   * get all
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter, projection, limit, skip, sort }
   * options: { readPreference? } built by the caller: { readPreference: Constants.ReadPrimary } to see the writes just
   *   done, otherwise null (the read preference of the client: a secondary may answer); the time limit of the config
   *   is added
   * return: { status, value } or { status, error: { message, error } }
   */
  getAll: async (config, filter, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    try {
      const { filter: findFilter, projection, limit, skip, sort } = filter;
      const values = await config.collection
        .find(findFilter, { ...options, maxTimeMS: config.maxTimeMS })
        .project(projection)
        .sort(sort)
        .skip(skip || 0)
        .limit(limit || 0)
        .toArray();

      const logValues = values.map((item) => {
        return { id: item.id, name: item.name, status: item.status };
      });

      console.log(
        `\nDB Calling: ${config.serviceName} getAll with filter ${logFilter} returned ${
          values.length
        } objs: ${JSON.stringify(logValues, CommonUtils.stringifyList, 2)}. Finished in ${CommonUtils.getDuration(
          time
        )} ms`
      );

      return { status: 200, value: values, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} getAll with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * count the objects of a filter
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter, countLimit? } countLimit: count at most this many (a list does not count a whole large
   *   collection), e.g. { filter: { status: 'active' }, countLimit: 1001 } -> 1001 when there are 5000
   * options: { readPreference? } the options of the read, built by the caller (see getAll), otherwise null
   * return: { status, value } or { status, error: { message, error } }
   */
  getAllCount: async (config, filter, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    try {
      const countOptions = { ...options, maxTimeMS: config.maxTimeMS };
      if (filter.countLimit) {
        countOptions.limit = filter.countLimit;
      }

      const count = await config.collection.countDocuments(filter.filter, countOptions);

      console.log(
        `\nDB Calling: ${
          config.serviceName
        } getAllCount with filter ${logFilter} returned ${count} objs count. Finished in ${CommonUtils.getDuration(
          time
        )} ms`
      );

      return { status: 200, value: count, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${
          config.serviceName
        } getAllCount with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * get the objects with these ids
   * options: { readPreference? } the options of the read, built by the caller (see getAll), otherwise null
   */
  getAllByIDs: async (config, ids, projection, _ctx, options = null) => {
    return Public.getAll(config, { filter: { id: { $in: ids } }, projection }, _ctx, options);
  },

  /**
   * enum all: go through all the objects of a filter, some of them each time, so a work on very many objects has only a
   * few of them in memory
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter, projection } (the projection has the id)
   * iterator: an empty object the first time, then the same one each time; it knows how to continue:
   *   { ids, lastID, count, time }
   *   ids: the ids that were read, and their objects were not given yet
   *   lastID: the last id that was read
   *   count: how many objects were given
   *   time: when it started (CommonUtils.getStartTime)
   * options: { chunkSize?, readPreference? }
   *   chunkSize: how many objects at a time (ChunkSize), fewer when they are large
   *   readPreference: see getAll
   * returns { status, value: [objects] } or { status, error: { message, error } }
   *   value: the next objects, empty when all of them were given
   * example: 2500 students: 1000, 1000, 500, then none
   *   const iterator = {};
   *   for (;;) {
   *     const rStudents = await DbOpsUtils.enumAll(config, filter, iterator, _ctx);
   *     if (rStudents.error) {
   *       return rStudents;
   *     }
   *     if (!rStudents.value.length) {
   *       break;
   *     }
   *     // the work on rStudents.value
   *   }
   */
  enumAll: async (config, filter, iterator, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    try {
      const { chunkSize = Constants.ChunkSize, ...findOptions } = options || {};
      const readOptions = { ...findOptions, maxTimeMS: config.maxTimeMS };

      // 1. the first time: nothing was read yet
      if (!iterator.time) {
        Object.assign(iterator, { ids: [], lastID: null, count: 0, time });
      }

      let values = [];
      while (!values.length) {
        // 2. the next ids, when the objects of the previous ones were all given
        // example: 100000 students: 40000 ids, then 40000, then 20000, then none
        if (!iterator.ids.length) {
          const nextFilter = Utils.getNextFilter(filter.filter, iterator.lastID);
          iterator.ids = await Utils.getIDs(config, nextFilter, readOptions);
          if (!iterator.ids.length) {
            break;
          }

          iterator.lastID = iterator.ids.at(-1);
        }

        // 3. the objects of the first ids, as they are now
        // singleBatch: only one answer of the database (16 MB), the driver would read all of them in memory
        const ids = iterator.ids.slice(0, chunkSize);
        values = await config.collection
          .find({ id: { $in: ids } }, { ...readOptions, batchSize: ids.length, singleBatch: true })
          .project(filter.projection)
          .toArray();

        // 4. take their ids out of the iterator; the objects that did not fit in this answer are given the next time
        // (when none is found, all of them were deleted meanwhile, and the next ones are read now)
        // example: 1000 groups of 40 KB have 40 MB: 400 groups now, and 600 ids stay
        const readIDs = new Set(values.map((value) => value.id));
        const leftIDs = values.length ? ids.filter((id) => !readIDs.has(id)) : [];
        iterator.ids = [...leftIDs, ...iterator.ids.slice(chunkSize)];
      }

      iterator.count += values.length;

      // the time of this call, and at the end the time of all of them
      const result = values.length
        ? `returned ${values.length} objs. Finished in ${CommonUtils.getDuration(time)} ms`
        : `ended, ${iterator.count} objs in all. Finished in ${CommonUtils.getDuration(iterator.time)} ms`;
      console.log(`\nDB Calling: ${config.serviceName} enumAll with filter ${logFilter} ${result}`);

      return { status: 200, value: values, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} enumAll with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * get one
   * config: { serviceName, collection, maxTimeMS }
   * options: { readPreference? } the options of the read, built by the caller (see getAll), otherwise null
   * return: { status, value } or { status, error: { message, error } }
   */
  getOne: async (config, objID, projection, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();

    try {
      const filter = { id: objID };
      const value = await config.collection.findOne(filter, { projection, ...options, maxTimeMS: config.maxTimeMS });

      console.log(
        `\nDB Calling: ${config.serviceName} getOne for ${objID} returned: ${JSON.stringify(
          CommonUtils.protectData(value),
          CommonUtils.stringifyList,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // not found
      if (!value) {
        return Utils.error(404, `Not found ${objID}`, time, _ctx);
      }

      return { status: 200, value: value, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} getOne for ${objID}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * post
   * config: { serviceName, collection, maxTimeMS }
   * objInfo: { id?, name, status, ... } the fields of the object
   * return: { status, value } or { status, error: { message, error } }
   */
  post: async (config, objInfo, _ctx) => {
    const time = CommonUtils.getStartTime();

    objInfo.id = objInfo.id || CommonUtils.uuidc();
    objInfo.createdTimestamp = new Date().toISOString();
    objInfo.lastModifiedTimestamp = objInfo.createdTimestamp;
    objInfo.modifiedCount = 1;

    try {
      const value = await config.collection.insertOne(objInfo, { maxTimeMS: config.maxTimeMS });

      console.log(
        `\nDB Calling: ${config.serviceName} post for ${JSON.stringify(
          CommonUtils.protectData(objInfo),
          CommonUtils.stringifyList,
          2
        )} returned ${JSON.stringify(value, null, 2)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // not succeeded
      if (!value?.insertedId) {
        throw new Error(`Database insert failed`);
      }

      return { status: 201, value: objInfo, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} post for ${JSON.stringify(
          CommonUtils.protectData(objInfo),
          CommonUtils.stringifyList,
          2
        )}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * post all: insert several objects in one call (as post does for one); a failure can leave some of them inserted
   * config: { serviceName, collection, maxTimeMS }
   * return: { status, value: [ the inserted objects ] } or { status, error: { message, error } }
   */
  postAll: async (config, objsInfo, _ctx) => {
    const time = CommonUtils.getStartTime();

    const createdTimestamp = new Date().toISOString();
    for (const objInfo of objsInfo) {
      objInfo.id = objInfo.id || CommonUtils.uuidc();
      objInfo.createdTimestamp = createdTimestamp;
      objInfo.lastModifiedTimestamp = createdTimestamp;
      objInfo.modifiedCount = 1;
    }

    const ids = objsInfo.map((objInfo) => objInfo.id);

    try {
      const r = await config.collection.insertMany(objsInfo, { maxTimeMS: config.maxTimeMS });

      console.log(
        `\nDB Calling: ${config.serviceName} postAll for ids ${JSON.stringify(
          ids,
          CommonUtils.stringifyList
        )} inserted ${r.insertedCount} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 201, value: objsInfo, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} postAll for ids ${JSON.stringify(
          ids,
          CommonUtils.stringifyList
        )}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * delete
   * config: { serviceName, collection, maxTimeMS }
   * return: { status, value } or { status, error: { message, error } }
   */
  delete: async (config, objID, projection, _ctx) => {
    const time = CommonUtils.getStartTime();

    try {
      const filter = { id: objID };
      const r = await config.collection.findOneAndDelete(filter, {
        projection,
        includeResultMetadata: true,
        maxTimeMS: config.maxTimeMS,
      });

      console.log(
        `\nDB Calling: ${config.serviceName} delete for ${objID} returned ${JSON.stringify(
          { ...r, value: CommonUtils.protectData(r.value) },
          CommonUtils.stringifyList,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // not found
      if (r.lastErrorObject?.n === 0) {
        return Utils.error(404, `Not found ${objID}`, time, _ctx);
      }

      return { status: 200, value: r.value, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} delete for ${objID}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * delete all the objects of a filter (never without a filter: that would empty the collection)
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter }
   * return: { status, value: deleted count } or { status, error: { message, error } }
   */
  deleteAll: async (config, filter, _ctx) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    const findFilter = filter?.filter;
    if (!findFilter || Object.keys(findFilter).length === 0) {
      return Utils.error(400, 'Delete all requires a filter', time, _ctx);
    }

    try {
      const r = await config.collection.deleteMany(findFilter, { maxTimeMS: config.maxTimeMS });

      console.log(
        `\nDB Calling: ${config.serviceName} deleteAll with filter ${logFilter} deleted ${
          r.deletedCount
        } objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.deletedCount, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} deleteAll with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * put
   * config: { serviceName, collection, maxTimeMS, returnDocument? }
   * objInfo: { name, status, 'user.name', ... } the fields that change
   * options: { filter?, max? }
   *   filter: the object is changed only when it also matches this filter (a conditional update, done in one database
   *     call: { status: 'pending' }); otherwise nothing is changed and the answer is 409 (or 404)
   *   max: fields that never go back, written only when the value is greater than the one they have ({ percentage: 40 })
   * return: { status, value } or { status, error: { message, error } }
   */
  put: async (config, objID, objInfo, projection, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const extraFilter = options?.filter;

    try {
      const returnDocument = config.returnDocument || 'after';

      const update = {
        $set: { ...objInfo, lastModifiedTimestamp: new Date().toISOString() },
        $inc: { modifiedCount: 1 },
      };
      if (options?.max) {
        update.$max = options.max;
      }

      const r = await config.collection.findOneAndUpdate({ ...extraFilter, id: objID }, update, {
        returnDocument,
        includeResultMetadata: true,
        projection,
        maxTimeMS: config.maxTimeMS,
      });

      console.log(
        `\nDB Calling: ${config.serviceName} put for ${objID} with ${JSON.stringify(
          CommonUtils.protectData(objInfo),
          CommonUtils.stringifyList
        )}, max ${JSON.stringify(options?.max || {})} with filter ${JSON.stringify(
          CommonUtils.protectData(extraFilter) || {}
        )} returned document ${returnDocument} ${JSON.stringify(
          { ...r, value: CommonUtils.protectData(r.value) },
          CommonUtils.stringifyList,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // not found (or the filter is not matched)
      if (r.lastErrorObject?.n === 0) {
        return await Utils.notMatched(config, objID, extraFilter, time, _ctx);
      }

      return { status: 200, value: r.value, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} put for ${objID}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * put all: set the same fields in all the objects of a filter (never without a filter: that would change the whole
   * collection)
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter }
   * objInfo: { status, ... } the fields that change
   * return: { status, value: changed count } or { status, error: { message, error } }
   */
  putAll: async (config, filter, objInfo, _ctx) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    const findFilter = filter?.filter;
    if (!findFilter || Object.keys(findFilter).length === 0) {
      return Utils.error(400, 'Put all requires a filter', time, _ctx);
    }

    try {
      const r = await config.collection.updateMany(
        findFilter,
        {
          $set: { ...objInfo, lastModifiedTimestamp: new Date().toISOString() },
          $inc: { modifiedCount: 1 },
        },
        { maxTimeMS: config.maxTimeMS }
      );

      console.log(
        `\nDB Calling: ${config.serviceName} putAll with ${JSON.stringify(
          CommonUtils.protectData(objInfo)
        )} with filter ${logFilter} changed ${r.modifiedCount} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} putAll with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * put many: change many objects in one call, each one with its own fields
   * an object that another request changed after it was read (it has another modifiedCount) is not written
   * config: { serviceName, collection, maxTimeMS }
   * changes: [{ id, modifiedCount, objInfo, isModified? }]
   *   modifiedCount: the one that the object had when it was read, objInfo: the fields that are written
   *   isModified: false when the object shows the same as before (only the modifiedCount of a reference is written): its
   *     own modifiedCount and lastModifiedTimestamp stay
   * returns { status, value, ids } or { status, error: { message, error } }
   *   value: how many were written; less than the changes when some of them were changed (or deleted) meanwhile
   *   ids: the objects that are modified (without the ones with isModified false)
   * example: the classes of two students
   *   changes: [
   *     { id: 'jane', modifiedCount: 5, objInfo: { classes: [...] } },
   *     { id: 'john', modifiedCount: 1, objInfo: { classes: [...] }, isModified: false },
   *   ]
   *   returns: { status: 200, value: 2, ids: ['jane'] }
   */
  putMany: async (config, changes, _ctx) => {
    const time = CommonUtils.getStartTime();

    // the database refuses an empty write
    if (!changes.length) {
      return { status: 200, value: 0, ids: [], time: CommonUtils.getDuration(time) };
    }

    const allIDs = changes.map((change) => change.id);
    try {
      // one operation for each object
      const lastModifiedTimestamp = new Date().toISOString();
      const operations = [];
      const ids = [];
      for (const { id, modifiedCount, objInfo, isModified = true } of changes) {
        const filter = { id, modifiedCount };
        if (isModified) {
          const update = { $set: { ...objInfo, lastModifiedTimestamp }, $inc: { modifiedCount: 1 } };
          operations.push({ updateOne: { filter, update } });
          ids.push(id);
        } else {
          operations.push({ updateOne: { filter, update: { $set: objInfo } } });
        }
      }

      // not ordered: the objects do not depend on each other
      const r = await config.collection.bulkWrite(operations, { ordered: false, maxTimeMS: config.maxTimeMS });

      console.log(
        `\nDB Calling: ${config.serviceName} putMany for ids ${JSON.stringify(
          allIDs,
          CommonUtils.stringifyList
        )} changed ${r.modifiedCount} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, ids, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} putMany for ids ${JSON.stringify(
          allIDs,
          CommonUtils.stringifyList
        )}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * patch
   * config: { serviceName, collection, maxTimeMS }
   * patchInfo: { set, unset, add, remove, removeWhere }
   *   removeWhere: { <array field>: <condition> } removes the elements of an array that match a condition (internal
   *   only, never from a request: { schools: { roles: { $size: 0 } } } removes the memberships without roles)
   * return: { status, value } or { status, error: { message, error } }
   */
  patch: async (config, objID, patchInfo, projection, _ctx) => {
    const time = CommonUtils.getStartTime();
    const logPatch = JSON.stringify(CommonUtils.protectData(patchInfo), CommonUtils.stringifyList);

    // create operation
    let bulkOperations = [];

    try {
      const filter = { id: objID };

      // order is set, add, remove, removeWhere, unset

      // set
      if (Object.keys(patchInfo.set || {}).length) {
        bulkOperations.push({
          updateOne: {
            filter,
            update: {
              $set: { ...patchInfo.set },
            },
          },
        });
      }

      // add
      const pushOperations = DbOpsArrayUtils.getPushBulkOpsFromArray(filter, patchInfo.add, _ctx);
      bulkOperations = bulkOperations.concat(pushOperations);

      // remove
      const pullOperations = DbOpsArrayUtils.getPullBulkOpsFromArray(filter, patchInfo.remove, _ctx);
      bulkOperations = bulkOperations.concat(pullOperations);

      // remove the elements that match a condition
      if (Object.keys(patchInfo.removeWhere || {}).length) {
        bulkOperations.push({
          updateOne: { filter, update: { $pull: { ...patchInfo.removeWhere } } },
        });
      }

      // unset
      if (Array.isArray(patchInfo.unset) && patchInfo.unset.length) {
        // convert array to document
        let unset = {};
        patchInfo.unset.forEach((item) => (unset[item] = 1));
        bulkOperations.push({
          updateOne: { filter, update: { $unset: unset } },
        });
      }

      if (bulkOperations.length) {
        // do a bulk write operation followed by a get
        let r = await config.collection.bulkWrite(bulkOperations, { ordered: true, maxTimeMS: config.maxTimeMS });
        console.log(
          `\nDB Calling: ${config.serviceName} patch for ${objID} with ${logPatch}, ${
            bulkOperations.length
          } operations, returned ${JSON.stringify(r, null, 2)}`
        );

        if (!r?.matchedCount) {
          return Utils.error(404, `Not found: patch ${objID}`, time, _ctx);
        }
      }

      // since get may not return latest object use findOneAndUpdate and add last operation for metadata (modified info)
      const changesUpdate = {
        $set: { lastModifiedTimestamp: new Date().toISOString() },
        $inc: { modifiedCount: 1 },
      };
      const r = await config.collection.findOneAndUpdate(filter, changesUpdate, {
        returnDocument: 'after',
        includeResultMetadata: true,
        projection,
        maxTimeMS: config.maxTimeMS,
      });

      console.log(
        `\nDB Calling: ${config.serviceName} patch for ${objID} with ${JSON.stringify(
          CommonUtils.protectData(changesUpdate)
        )} returned document after ${JSON.stringify(
          { ...r, value: CommonUtils.protectData(r.value) },
          CommonUtils.stringifyList,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      // not found
      if (r.lastErrorObject?.n === 0) {
        return Utils.error(404, `Not found: ${objID}`, time, _ctx);
      }

      return { status: 200, value: r.value, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${
          config.serviceName
        } patch for ${objID} with ${logPatch}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references add many
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName }
   * objInfo: { id, name, modifiedCount, ... } the object that is added
   * return: { status, value } or { status, error: { message, error } }
   */
  addManyReferences: async (config, targetsIDs, ref, objInfo, _ctx) => {
    const time = CommonUtils.getStartTime();

    try {
      // examples of fieldName: user, schools[]
      // !!! this function does not work for inner arrays like this schedules[].location (only last field is ok to be array)
      // otherwise objinfo must include info about the inner arrays and filters must be constructed with elemMatch and same for arrayFilters

      const lastFieldIsArray = ref.fieldName.slice(-2) == '[]';

      // remove [] from last field
      const refFieldName = lastFieldIsArray ? ref.fieldName.slice(0, -2) : ref.fieldName;
      const { filterField, updateField } = Utils.getReferencesUpdateMany(refFieldName, objInfo, _ctx);

      const filters = { id: { $in: targetsIDs } };
      const arrayFilters = [];

      let setObj = {};
      for (const key in objInfo) {
        setObj[`${updateField}.${key}`] = objInfo[key]; // schools.id: ..
      }

      // update obj
      let r = null;
      if (lastFieldIsArray) {
        // add to array
        r = await config.collection.updateMany(
          {
            ...filters,
            [filterField]: { $nin: [objInfo.id] }, // schools.id: ...
          },
          {
            $push: {
              [updateField]: objInfo, // schools: ...
            },
            $set: {
              lastModifiedTimestamp: new Date().toISOString(),
            },
            $inc: {
              modifiedCount: 1,
            },
          },
          {
            arrayFilters,
            maxTimeMS: config.maxTimeMS,
          }
        );
      } else {
        r = await config.collection.updateMany(
          {
            ...filters,
          },
          {
            $set: {
              ...setObj,
              lastModifiedTimestamp: new Date().toISOString(),
            },
            $inc: {
              modifiedCount: 1,
            },
          },
          {
            arrayFilters,
            maxTimeMS: config.maxTimeMS,
          }
        );
      }

      console.log(
        `\nDB Calling: ${config.serviceName} addManyReferences for field '${ref.fieldName}' for ids ${JSON.stringify(
          filters,
          CommonUtils.stringifyList
        )} with info ${JSON.stringify(objInfo)} returned ${JSON.stringify(
          r,
          null,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} addManyReferences for field '${
          ref.fieldName
        }' for ids ${JSON.stringify(targetsIDs, CommonUtils.stringifyList)} with info ${JSON.stringify(
          objInfo
        )}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references update many: where an object is referenced, the referenced object is updated, only when it is older
   * than the object (its modifiedCount is missing or smaller than the one of the object): a change that comes back
   * through a cycle of notifications, or a late notification of an older change, changes nothing
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName, translations? } (translations: the translated fields of the referenced object, written with it,
   *   see TranslationsUtils.addReferenceTranslations)
   * objInfo: { id, name, modifiedCount, createdTimestamp, ... } the object (projected)
   * options: { filter?, withoutIDs? }
   *   filter: only the objects of this filter ({ id: { $in: ids } })
   *   withoutIDs: the ids are not returned, when the caller does not need them and very many objects can have the
   *     reference (the school of all its users)
   * return: { status, value: updated count, ids?: [ the ids of the updated objects ] } or { status, error }
   */
  updateManyReferences: async (config, ref, objInfo, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const extraFilter = options?.filter;

    try {
      // examples of fieldName:
      // user, schools[], schedules[].location, etc
      const { filterField, updateField, arrayFilters } = Utils.getReferencesUpdateMany(ref.fieldName, objInfo, _ctx);

      let setObj = {};
      for (const key in objInfo) {
        setObj[`${updateField}.${key}`] = objInfo[key]; // schedules.$[schedules].location.id: ...
      }

      // its translations (ref.translations: _lang_en.user.status), written with it
      TranslationsUtils.addReferenceTranslations(setObj, ref, objInfo, _ctx);

      // only the older referenced objects: an object with a modifiedCount (without it: everywhere it is referenced)
      const hasModifiedCount = typeof objInfo.modifiedCount === 'number';
      const filter = hasModifiedCount
        ? Utils.getFilterForObjectsToUpdate(ref.fieldName, objInfo)
        : { [filterField]: objInfo.id }; // schedules.location.id: ...
      const updateArrayFilters = hasModifiedCount
        ? Utils.getArrayFiltersForObjectsToUpdate(arrayFilters, objInfo)
        : arrayFilters;

      // update them, some at a time; a newer referenced object written meanwhile (by another request) is not overwritten
      const update = {
        $set: { ...setObj, lastModifiedTimestamp: new Date().toISOString() },
        $inc: { modifiedCount: 1 },
      };
      const { value, foundCount, ids } = await Utils.updateManyInChunks(
        config,
        { ...extraFilter, ...filter },
        update,
        updateArrayFilters, // [{ schedules.location.id: '...', $or: [ schedules.location.modifiedCount... ] }]
        options
      );

      console.log(
        `\nDB Calling: ${config.serviceName} updateManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} changed ${value} objs, of ${foundCount} with an older one. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value, ids, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} updateManyReferences for '${
          ref.fieldName
        }' with info ${JSON.stringify(objInfo)}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references put many: the references to some objects are set as these objects are now, in one call
   * - an object that should not have the reference loses it
   * - an object that should have the reference and does not have it gets it
   * - an older reference (its modifiedCount is smaller than the one of the object) is updated
   * only the references are changed: the modifiedCount of the objects that have them stays; it is increased only when
   * another service has to see that they changed (options.increaseModifiedCount)
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName } a list at the top of the object (groups[])
   * referencedObjs: [{ objInfo, targetsIDs? }]
   *   objInfo: the referenced object (projected), with its modifiedCount
   *   targetsIDs: the ids of all the objects that should have a reference to it; without them no object gets or loses
   *     it, only the older references are updated
   * options: { filter?, increaseModifiedCount? }
   *   filter: only the objects of this filter get or lose a reference
   *   increaseModifiedCount: the changed objects get a higher modifiedCount, and their ids are returned; the ids are
   *     found by lastChangedUuid, which is written with the change, so the collection needs the index
   *     { lastChangedUuid: 1, id: 1 }
   * returns { status, value: count of the changes, ids } or { status, error: { message, error } }
   *   ids: the ids of the changed objects, only with increaseModifiedCount, otherwise []
   */
  putManyReferences: async (config, ref, referencedObjs, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();

    // the database refuses an empty write
    if (!referencedObjs.length) {
      return { status: 200, value: 0, ids: [], time: CommonUtils.getDuration(time) };
    }

    //
    // example: the group A has another name, john left it and mary joined it
    //    referencedObjs: [{ objInfo: { id: 'A', name: 'Chess', modifiedCount: 5 }, targetsIDs: ['jane', 'mary'] }]
    //    before: jane [{ id: 'A', name: 'Games', modifiedCount: 4 }], john [{ id: 'A', ... }], mary []
    //    after:  jane [{ id: 'A', name: 'Chess', modifiedCount: 5 }], john [], mary [{ id: 'A', name: 'Chess', ... }]
    //
    const ids = referencedObjs.map(({ objInfo }) => objInfo.id);
    const logIDs = JSON.stringify(ids, CommonUtils.stringifyList);
    try {
      const fieldName = ref.fieldName.replace('[]', ''); // groups
      const extraFilter = options?.filter || {};
      const operations = [];

      // what is written in each changed object, with its references
      // example: { $set: { lastChangedUuid: 'U1' }, $inc: { modifiedCount: 1 } }
      const lastChangedUuid = CommonUtils.uuidc();
      const change = options?.increaseModifiedCount ? { $set: { lastChangedUuid }, $inc: { modifiedCount: 1 } } : {};

      for (const { objInfo, targetsIDs } of referencedObjs) {
        if (targetsIDs) {
          // 1. the objects that should not have the reference lose it (john)
          const withReference = { [`${fieldName}.id`]: objInfo.id, id: { $nin: targetsIDs } };
          operations.push({
            updateMany: {
              filter: { $and: [withReference, extraFilter] },
              update: { ...change, $pull: { [fieldName]: { id: objInfo.id } } },
            },
          });

          // 2. the objects that should have the reference and do not have it get it (mary)
          const withoutReference = { id: { $in: targetsIDs }, [`${fieldName}.id`]: { $ne: objInfo.id } };
          operations.push({
            updateMany: {
              filter: { $and: [withoutReference, extraFilter] },
              update: { ...change, $push: { [fieldName]: objInfo } },
            },
          });
        }
      }

      // 3. the older references are updated (jane); a newer one, that a notification has just written, stays
      const objsInfo = referencedObjs.map(({ objInfo }) => objInfo);
      const chunks = Utils.getUpdateChunks(objsInfo);
      for (const chunkObjs of chunks) {
        const { filter, update, arrayFilters } = Utils.getOlderReferencesUpdate(fieldName, chunkObjs);
        operations.push({
          updateMany: {
            filter,
            update: { ...change, $set: { ...update.$set, ...change.$set } },
            arrayFilters,
          },
        });
      }

      // not ordered: the operations do not depend on each other
      const r = await config.collection.bulkWrite(operations, { ordered: false, maxTimeMS: config.maxTimeMS });

      // the answer has no ids: the changed objects are the ones with the uuid of this change
      let changedIDs = [];
      if (options?.increaseModifiedCount && r.modifiedCount) {
        const readOptions = { readPreference: Constants.ReadPrimary, maxTimeMS: config.maxTimeMS };
        changedIDs = await Utils.getIDs(config, { lastChangedUuid }, readOptions);
      }

      console.log(
        `\nDB Calling: ${config.serviceName} putManyReferences for '${ref.fieldName}' with ids ${logIDs} did ${
          r.modifiedCount
        } changes. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, ids: changedIDs, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} putManyReferences for '${
          ref.fieldName
        }' with ids ${logIDs}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references id update many: where an object that got another id is referenced, the referenced object takes its new
   * id (its other fields follow with updateManyReferences)
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName }
   * previousID: the id of the referenced object, objID: the new id
   * options: { keepModifiedCount? }
   *   keepModifiedCount: the modifiedCount of the objects that have the reference is not increased (a resync)
   * return: { status, value: updated count, ids: [ the ids of the updated objects ] } or { status, error }
   */
  updateManyReferencesID: async (config, ref, previousID, objID, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();

    try {
      // the objects that reference the previous id
      const { filterField, updateField, arrayFilters } = Utils.getReferencesUpdateMany(
        ref.fieldName,
        { id: previousID },
        _ctx
      );

      // their new id, some at a time (the write checks the previous id again: an object changed meanwhile is not
      // overwritten)
      const update = {
        $set: { [`${updateField}.id`]: objID, lastModifiedTimestamp: new Date().toISOString() },
      };
      if (!options?.keepModifiedCount) {
        update.$inc = { modifiedCount: 1 };
      }

      const { value, ids } = await Utils.updateManyInChunks(
        config,
        { [filterField]: previousID },
        update,
        arrayFilters // [{ students.id: previousID }]
      );

      console.log(
        `\nDB Calling: ${config.serviceName} updateManyReferencesID for '${
          ref.fieldName
        }' from ${previousID} to ${objID} changed ${value} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value, ids, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} updateManyReferencesID for '${
          ref.fieldName
        }' from ${previousID} to ${objID}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(
          time
        )} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references delete many
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName }
   * objInfo: { id }
   * options: { filter?, keepModifiedCount?, withoutIDs? }
   *   filter: only the objects that also match this filter ({ id: { $nin: ids } }: all but these)
   *   keepModifiedCount: the modifiedCount of the objects that have the reference is not increased (a resync)
   *   withoutIDs: the ids are not returned (see updateManyReferences)
   * return: { status, value: updated count, ids?: [ the ids of the updated objects ] } or { status, error }
   */
  deleteManyReferences: async (config, ref, objInfo, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const extraFilter = options?.filter;

    try {
      // examples of fieldName:
      // user, schools[], schedules[].location, etc

      const lastFieldIsArray = ref.fieldName.slice(-2) == '[]';

      // remove [] from last field
      const refFieldName = lastFieldIsArray ? ref.fieldName.slice(0, -2) : ref.fieldName;
      const { filterField, updateField, arrayFilters } = Utils.getReferencesUpdateMany(refFieldName, objInfo, _ctx);

      let setObj = {};
      let setProps = {};
      for (const key in objInfo) {
        if (key === 'id') {
          continue;
        }

        const setKey = `${updateField}.${key}`; // schedules.$[schedules].location.name: ...
        setObj[setKey] = objInfo[key];
        setProps[setKey] = 1;
      }

      // remove it from the array, or its fields from the object
      const removal = lastFieldIsArray
        ? { $pull: { [updateField]: { id: objInfo.id } } } //  schedules.$[schedules].location: ...
        : { $unset: setProps }; //  schedules.$[schedules].location.name ....
      const update = {
        ...removal,
        $set: { lastModifiedTimestamp: new Date().toISOString() },
      };
      if (!options?.keepModifiedCount) {
        update.$inc = { modifiedCount: 1 };
      }

      // update them, some at a time
      const { value, ids } = await Utils.updateManyInChunks(
        config,
        { ...extraFilter, [filterField]: objInfo.id }, // schedules.location.id: ...
        update,
        arrayFilters, // [{ schedules.location.id: '...' }]
        options
      );

      console.log(
        `\nDB Calling: ${config.serviceName} deleteManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} and filter ${JSON.stringify(
          extraFilter || {},
          CommonUtils.stringifyList
        )} changed ${value} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value, ids, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${config.serviceName} deleteManyReferences for '${
          ref.fieldName
        }' with info ${JSON.stringify(objInfo)}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },
};

module.exports = { ...Public };
