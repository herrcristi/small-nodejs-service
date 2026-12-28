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
        } objs: ${JSON.stringify(logValues, null, 2)}. Finished in ${CommonUtils.getDuration(time)} ms`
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
   * get the values that a field has in the objects of a filter, each one once
   * config: { serviceName, collection, maxTimeMS }
   * filter: { filter }
   * options: { readPreference? } the options of the read, built by the caller (see getAll), otherwise null
   * example: 'state', { filter: { parentID: 'job1' } } -> { status: 200, value: ['inprogress', 'success'] }
   * return: { status, value: [ values ] } or { status, error: { message, error } }
   */
  getAllValues: async (config, fieldName, filter, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const logFilter = JSON.stringify(filter, CommonUtils.stringifyFilter, 2);

    try {
      const values = await config.collection.distinct(fieldName, filter.filter, {
        ...options,
        maxTimeMS: config.maxTimeMS,
      });

      console.log(
        `\nDB Calling: ${config.serviceName} getAllValues of '${fieldName}' with filter ${logFilter} returned ${JSON.stringify(
          values
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: values, time: CommonUtils.getDuration(time) };
    } catch (e) {
      console.log(
        `\nDB Calling Failed: ${
          config.serviceName
        } getAllValues of '${fieldName}' with filter ${logFilter}. Error ${CommonUtils.getLogError(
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
        `\nDB Calling: ${config.serviceName} postAll for ids ${JSON.stringify(ids)} inserted ${
          r.insertedCount
        } objs. Finished in ${CommonUtils.getDuration(time)} ms`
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
   * options: { filter?, max?, inc? }
   *   filter: the object is changed only when it also matches this filter (a conditional update, done in one database
   *     call: { status: 'pending' }); otherwise nothing is changed and the answer is 409 (or 404)
   *   max: fields that never go back, written only when the value is greater than the one they have ({ percentage: 40 })
   *   inc: numbers added to the fields ({ percentage: 12.5 }, also negative)
   * return: { status, value } or { status, error: { message, error } }
   */
  put: async (config, objID, objInfo, projection, _ctx, options = null) => {
    const time = CommonUtils.getStartTime();
    const extraFilter = options?.filter;

    try {
      const returnDocument = config.returnDocument || 'after';

      const update = {
        $set: { ...objInfo, lastModifiedTimestamp: new Date().toISOString() },
        $inc: { ...options?.inc, modifiedCount: 1 },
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
        )}, max ${JSON.stringify(options?.max || {})}, inc ${JSON.stringify(options?.inc || {})} with filter ${JSON.stringify(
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
          filters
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

      // the objects to update (on the primary: the referenced objects written just before in the same request are seen)
      const objects = await config.collection
        .find(filter, { readPreference: Constants.ReadPrimary, maxTimeMS: config.maxTimeMS })
        .project({ _id: 0, id: 1 })
        .toArray();
      const ids = objects.map((item) => item.id);
      if (!ids.length) {
        console.log(
          `\nDB Calling: ${config.serviceName} updateManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
            objInfo
          )}: no older referenced object. Finished in ${CommonUtils.getDuration(time)} ms`
        );
        return { status: 200, value: 0, ids: [], time: CommonUtils.getDuration(time) };
      }

      // update obj: the filter is checked again by the write itself, so a newer referenced object written meanwhile (by
      // another request) is not overwritten
      const r = await config.collection.updateMany(
        { ...filter, id: { $in: ids } },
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
          arrayFilters: updateArrayFilters, // [{ schedules.location.id: '...', $or: [ schedules.location.modifiedCount... ] }]
          maxTimeMS: config.maxTimeMS,
          //explain: 'executionStats'
        }
      );

      console.log(
        `\nDB Calling: ${config.serviceName} updateManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} for ids ${JSON.stringify(ids)} returned ${JSON.stringify(r, null, 2)}. Finished in ${CommonUtils.getDuration(
          time
        )} ms`
      );

      return { status: 200, value: r.modifiedCount, ids, time: CommonUtils.getDuration(time) };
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
      const objects = await config.collection
        .find({ [filterField]: previousID }, { readPreference: Constants.ReadPrimary, maxTimeMS: config.maxTimeMS })
        .project({ _id: 0, id: 1 })
        .toArray();
      const ids = objects.map((item) => item.id);
      if (!ids.length) {
        return { status: 200, value: 0, ids: [], time: CommonUtils.getDuration(time) };
      }

      // their new id (the write checks the previous id again: an object changed meanwhile is not overwritten)
      const r = await config.collection.updateMany(
        { [filterField]: previousID, id: { $in: ids } },
        {
          $set: { [`${updateField}.id`]: objID, lastModifiedTimestamp: new Date().toISOString() },
          $inc: { modifiedCount: 1 },
        },
        { arrayFilters, maxTimeMS: config.maxTimeMS } // [{ students.id: previousID }]
      );

      console.log(
        `\nDB Calling: ${config.serviceName} updateManyReferencesID for '${
          ref.fieldName
        }' from ${previousID} to ${objID} for ids ${JSON.stringify(ids)} returned ${JSON.stringify(
          r,
          null,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, ids, time: CommonUtils.getDuration(time) };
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

      // update obj
      let r = null;
      if (lastFieldIsArray) {
        // remove from array
        r = await config.collection.updateMany(
          { ...extraFilter, [filterField]: objInfo.id }, // schedules.location.id: ...
          {
            $pull: {
              [updateField]: { id: objInfo.id }, //  schedules.$[schedules].location: ...
            },
            $set: {
              lastModifiedTimestamp: new Date().toISOString(),
            },
            $inc: {
              modifiedCount: 1,
            },
          },
          {
            arrayFilters, // [{ schedules.location.id: '...' }]
            maxTimeMS: config.maxTimeMS,
          }
        );
      } else {
        r = await config.collection.updateMany(
          { ...extraFilter, [filterField]: objInfo.id }, // schedules.location.id: ...
          {
            $unset: setProps, //  schedules.$[schedules].location.name ....
            $set: {
              lastModifiedTimestamp: new Date().toISOString(),
            },
            $inc: {
              modifiedCount: 1,
            },
          },
          {
            arrayFilters, // [{ schedules.location.id: '...' }]
            maxTimeMS: config.maxTimeMS,
          }
        );
      }

      console.log(
        `\nDB Calling: ${config.serviceName} deleteManyReferences for '${ref.fieldName}' with info ${JSON.stringify(
          objInfo
        )} and filter ${JSON.stringify(extraFilter || {})} returned ${JSON.stringify(
          r,
          null,
          2
        )}. Finished in ${CommonUtils.getDuration(time)} ms`
      );

      return { status: 200, value: r.modifiedCount, time: CommonUtils.getDuration(time) };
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
