/**
 * Database operation utils
 *
 * config: { serviceName, collection, maxTimeMS }; every database call carries the time limit of its config
 * (maxTimeMS, in milliseconds, given by the application): the server stops a call that runs longer and the request
 * answers 503
 */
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

  // how many objects are read at once by a work on very many of them (getAllInChunks): 1000 at a time are as fast as
  // 5000, need less memory, and the other requests are answered between them
  ChunkSize: 1000,

  // how many ids are read at once, when the objects themselves are not read (updateManyInChunks)
  IDsChunkSize: 5000,

  // how many ids of a filter are read at once at most (getIDsInChunks)
  MaxIDs: 40 * 1000,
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
   * get the ids of all the objects of a filter, some at a time, each one once
   * config: { collection }
   * filter: a filter of the database ({ 'classes.id': 'math' })
   * options: { chunkSize, readPreference?, maxTimeMS } chunkSize: how many ids at a time
   * each time: { ids, percentage } percentage: how much of all of them was given, with these ones
   * it throws what the database throws
   */
  getIDsInChunks: async function* (config, filter, options) {
    const { chunkSize, ...readOptions } = options;
    const projection = { _id: 0, id: 1 };

    // 1. a few objects (MaxIDs at most), the usual case: all their ids are read at once, with the index of the filter
    const values = await config.collection
      .find(filter, readOptions)
      .project(projection)
      .limit(Constants.MaxIDs + 1)
      .toArray();
    if (values.length <= Constants.MaxIDs) {
      const allIDs = values.map((value) => value.id);
      for (let start = 0; start < allIDs.length; start += chunkSize) {
        const ids = allIDs.slice(start, start + chunkSize);
        yield { ids, percentage: ((start + ids.length) * 100) / allIDs.length };
      }
      return;
    }

    // 2. very many objects: they are read in the order of their id, each time the ones after the last id
    // example: the filter { 'classes.id': 'math' }, and the last id was 'jane'
    //   { $and: [{ 'classes.id': 'math' }, { id: { $gt: 'jane' } }] }
    const totalCount = await config.collection.countDocuments(filter, readOptions);
    let readCount = 0;
    let lastID = null;
    for (;;) {
      const nextFilter = lastID ? { $and: [filter, { id: { $gt: lastID } }] } : filter;
      const nextValues = await config.collection
        .find(nextFilter, { ...readOptions, hint: { id: 1 } }) // with another index all of them are sorted each time
        .project(projection)
        .sort({ id: 1 })
        .limit(chunkSize)
        .toArray();
      if (!nextValues.length) {
        return;
      }

      const ids = nextValues.map((value) => value.id);
      readCount += ids.length;
      lastID = ids.at(-1);

      // 100 at most: other objects can be added after they were counted
      yield { ids, percentage: Math.min(100, (readCount * 100) / totalCount) };
    }
  },

  /**
   * get the objects of some ids, some at a time: as many as one answer of the database can have (16 MB)
   * config: { collection }, ids: the ids of the objects
   * projection: the fields of the objects (with the id), readOptions: { readPreference?, maxTimeMS }
   * each time: [objects] (one that was deleted meanwhile is not in them)
   * it throws what the database throws
   * example: 1000 groups of 40 KB have 40 MB: 400 groups, then other 400, then the last 200
   */
  getAllByIDsInChunks: async function* (config, ids, projection, readOptions) {
    let leftIDs = ids;
    while (leftIDs.length) {
      // singleBatch: only the first answer, the driver would read all of them in the memory
      const values = await config.collection
        .find({ id: { $in: leftIDs } }, { ...readOptions, batchSize: ids.length, singleBatch: true })
        .project(projection)
        .toArray();

      // the other ones were deleted meanwhile
      if (!values.length) {
        return;
      }
      yield values;

      // the ones that did not fit in this answer
      const readIDs = new Set(values.map((value) => value.id));
      leftIDs = leftIDs.filter((id) => !readIDs.has(id));
    }
  },

  /**
   * update all the objects of a filter, IDsChunkSize at a time: the ids of all of them can be too many for one update (a
   * command of the database has 16 MB at most, about 340000 ids)
   * config: { collection, maxTimeMS }
   * filter: the objects to change, update, arrayFilters: the change (updateMany of the database)
   * returns { value: count of the changed objects, ids: the objects of the filter }
   * it throws what the database throws
   */
  updateManyInChunks: async (config, filter, update, arrayFilters) => {
    // on the primary: the objects written just before in the same request are found
    const { maxTimeMS } = config;
    const idsOptions = { readPreference: Constants.ReadPrimary, maxTimeMS, chunkSize: Constants.IDsChunkSize };

    let value = 0;
    const allIDs = [];
    for await (const { ids } of Utils.getIDsInChunks(config, filter, idsOptions)) {
      // the filter is checked again by the write: an object that was changed meanwhile is not overwritten
      const idsFilter = { $and: [filter, { id: { $in: ids } }] };
      const r = await config.collection.updateMany(idsFilter, update, { arrayFilters, maxTimeMS });
      value += r.modifiedCount;
      ids.forEach((id) => allIDs.push(id));
    }
    return { value, ids: allIDs };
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
   * objInfo: the object, with its modifiedCount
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
   * the array filters of the objects to update in arrays (see getReferencesUpdateMany): only the older versions of the
   * notified object
   * [ { 'schedules.location.id': id } ] -> [ { 'schedules.location.id': id, $or: [ ...'schedules.location.' fields ] } ]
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
   * get all in chunks: all the objects of a filter, some at a time, so only a few of them are in memory
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter, projection } (the projection has the id)
   * options: { chunkSize?, readPreference?, alsoIDs? }
   *   chunkSize: how many objects at a time (ChunkSize), fewer when they are large (16 MB, an answer of the database)
   *   readPreference: see getAll
   *   alsoIDs: the ids of other objects that are given too
   * each time: { status, value: [objects], percentage } or { status, error } (then nothing more is read)
   *   percentage: how much of all of them was given, with these ones
   * example: 2500 students: 1000 with percentage 40, 1000 with 80, 500 with 100
   */
  getAllInChunks: async function* (config, filter, _ctx, options = null) {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    try {
      const { chunkSize = Constants.ChunkSize, alsoIDs = [], ...findOptions } = options || {};
      const readOptions = { ...findOptions, maxTimeMS: config.maxTimeMS };
      const idsOptions = { ...readOptions, chunkSize };
      const otherIDs = new Set(alsoIDs);

      // 1. the objects of the filter; each time only their ids are read, then the objects of these ids, so an object that
      // was changed meanwhile is read as it is now
      for await (const { ids, percentage } of Utils.getIDsInChunks(config, filter.filter, idsOptions)) {
        ids.forEach((id) => otherIDs.delete(id));
        for await (const values of Utils.getAllByIDsInChunks(config, ids, filter.projection, readOptions)) {
          yield { status: 200, value: values, percentage };
        }
      }

      // 2. the objects of alsoIDs that are not in the filter (all their ids can be too many for one filter)
      for (const ids of CommonUtils.getChunks([...otherIDs], chunkSize)) {
        for await (const values of Utils.getAllByIDsInChunks(config, ids, filter.projection, readOptions)) {
          yield { status: 200, value: values, percentage: 100 };
        }
      }

      console.log(
        `\nDB Calling: ${
          config.serviceName
        } getAllInChunks with filter ${logFilter} ended. Finished in ${CommonUtils.getDuration(time)} ms`
      );
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${
          config.serviceName
        } getAllInChunks with filter ${logFilter}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      yield Utils.exception(e, time, _ctx);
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
   * get all the objects that reference an object
   * ref: { fieldName } (user, students[], schedules[].location)
   * options: { readPreference? } the options of the read, built by the caller (see getAll), otherwise null
   * return: { status, value } or { status, error: { message, error } }
   */
  getAllByReference: async (config, ref, refID, projection, _ctx, options = null) => {
    const fieldName = ref.fieldName.replaceAll('[]', '');
    return Public.getAll(config, { filter: { [`${fieldName}.id`]: refID }, projection }, _ctx, options);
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
          null,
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
          null,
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
          null,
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
          ids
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
          null,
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
          CommonUtils.protectData(objInfo)
        )}, max ${JSON.stringify(options?.max || {})} with filter ${JSON.stringify(
          CommonUtils.protectData(extraFilter) || {}
        )} returned document ${returnDocument} ${JSON.stringify(
          { ...r, value: CommonUtils.protectData(r.value) },
          null,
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
          `\nDB Calling: ${config.serviceName} patch for ${objID} with ops: ${JSON.stringify(
            bulkOperations
          )} returned ${JSON.stringify(r, null, 2)}`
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
          null,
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
        `\nDB Calling Failed: ${config.serviceName} patch for ${objID} with operation ${JSON.stringify(
          bulkOperations
        )}. Error ${CommonUtils.getLogError(e)}. Finished in ${CommonUtils.getDuration(time)} ms`
      );
      return Utils.exception(e, time, _ctx);
    }
  },

  /**
   * references add many
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName }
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
        }' for ids ${JSON.stringify(targetsIDs)} with info ${JSON.stringify(objInfo)}. Error ${CommonUtils.getLogError(
          e
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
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
   * objInfo: the object (projected), with its modifiedCount
   * return: { status, value: updated count, ids: [ the ids of the updated objects ] } or { status, error }
   */
  updateManyReferences: async (config, ref, objInfo, _ctx) => {
    const time = CommonUtils.getStartTime();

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
      const { value, ids } = await Utils.updateManyInChunks(
        config,
        filter,
        update,
        updateArrayFilters // [{ schedules.location.id: '...', $or: [ schedules.location.modifiedCount... ] }]
      );

      console.log(
        `\nDB Calling: ${config.serviceName} updateManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} changed ${value} objs, of ${ids.length} with an older one. Finished in ${CommonUtils.getDuration(time)} ms`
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
   * references id update many: where an object that got another id is referenced, the referenced object takes its new
   * id (its other fields follow with updateManyReferences)
   * config: { serviceName, collection, maxTimeMS }
   * ref: { fieldName }
   * previousID: the id of the referenced object, objID: the new id
   * return: { status, value: updated count, ids: [ the ids of the updated objects ] } or { status, error }
   */
  updateManyReferencesID: async (config, ref, previousID, objID, _ctx) => {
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
        $inc: { modifiedCount: 1 },
      };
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
   * options: { filter? } only the objects that also match this filter ({ id: { $nin: ids } }: all but these)
   * return: { status, value } or { status, error: { message, error } }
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
        $inc: { modifiedCount: 1 },
      };

      // update them, some at a time
      const { value } = await Utils.updateManyInChunks(
        config,
        { ...extraFilter, [filterField]: objInfo.id }, // schedules.location.id: ...
        update,
        arrayFilters // [{ schedules.location.id: '...' }]
      );

      console.log(
        `\nDB Calling: ${config.serviceName} deleteManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} and filter ${JSON.stringify(
          extraFilter || {},
          CommonUtils.stringifyList
        )} changed ${value} objs. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value, time: CommonUtils.getDuration(time) };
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
