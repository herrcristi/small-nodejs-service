/**
 * Rest api utils
 */
const Aqp = require('api-query-params').default;
const Joi = require('joi');

const CommonUtils = require('./common.utils.js');

const Constants = {
  // the most objects of one list request (also for "all": limit -1)
  MaxLimit: 10000,
  // a list counts its objects up to this many, also for a page further than them (counting a whole large collection
  // on every list request is slow): more are shown as "1000+" (meta.moreThanCount)
  CountLimit: 1000,
  // the operators allowed inside a filter field (`a=x,y` gives $in, `a!=x` $ne, `a>1` $gt, ...); any other one is
  // refused, like $where
  FilterOperators: ['$in', '$nin', '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$exists', '$not', '$regex', '$options'],
  // a field of a projection or of a sort: names separated by dots (user.name), never an operator or an expression ($)
  FieldName: /^[\w-]+(\.[\w-]+)*$/,
  // the most ids of a request that reads objects by their ids (RestCommsUtils IDsChunkSize)
  MaxIDs: 5000,
};

/**
 * a request that reads objects by their ids (only between services)
 * example: { ids: ['math', 'art'], projection: { id: 1, name: 1 } }
 */
const SchemaByIDs = Joi.object().keys({
  ids: Joi.array().items(Joi.string().min(1).max(128)).min(1).max(Constants.MaxIDs).required(),
  projection: Joi.object().pattern(Constants.FieldName, Joi.number().valid(0, 1)).required(),
});

const Utils = {
  /**
   * a list request that is not valid (400)
   */
  invalid: (msg, _ctx) => {
    console.log(`\nList request not valid: ${msg}`);
    return { status: 400, error: { message: msg, error: new Error(msg) } };
  },

  /**
   * if a projection or a sort has only field names, with one of the allowed values; an expression as a value
   * ({ "x": "$user.email" }) would return a field under another name
   */
  hasValidFields: (fields, values) => {
    return Object.entries(fields || {}).every(
      ([field, value]) => Constants.FieldName.test(field) && values.includes(value)
    );
  },

  /**
   *  convert multi fields into OR fields
   */
  convertFilter: (filter, _ctx) => {
    let convertedFilter = {
      $and: [],
    };

    // make OR from the multi fields
    for (const field of Object.keys(filter)) {
      const value = filter[field];

      const innerFields = field.split(',');
      const orFilter = { $or: [] };
      for (const innerField of innerFields) {
        orFilter.$or.push({ [innerField]: value });
      }

      convertedFilter.$and.push(orFilter.$or.length === 1 ? orFilter.$or[0] : orFilter);
    }

    return convertedFilter;
  },

  /**
   * get validator for fields adding search fields
   * config: { filter, sort? }
   */
  getValidator: (config, _ctx) => {
    let validateKeys = {};

    // the value of a field: a text, a number, a boolean, a date, a regular expression (a search), null, or an object
    // of the allowed operators only
    const simpleValue = Joi.alternatives().try(
      Joi.string().allow(''),
      Joi.number(),
      Joi.boolean(),
      Joi.date(),
      Joi.object().instance(RegExp),
      Joi.valid(null)
    );
    const operatorValue = Joi.alternatives().try(simpleValue, Joi.array().items(simpleValue));
    const fieldValue = Joi.alternatives().try(
      simpleValue,
      Joi.object().pattern(Joi.string().valid(...Constants.FilterOperators), operatorValue)
    );

    // all other fields
    for (const field of config.filter) {
      validateKeys[field] = fieldValue;
      validateKeys[`_lang_${_ctx.lang}.${field}`] = fieldValue;
    }

    return Joi.object().keys({
      $and: Joi.array().items(
        Joi.object().keys({
          ...validateKeys,
          $or: Joi.array().items(
            Joi.object().keys({
              ...validateKeys,
            })
          ),
        })
      ),
    });
  },
};

const Public = {
  /**
   * the schema of a request that reads objects by their ids (RestCommsUtils.getAllByIDs)
   */
  getByIDsSchema: () => {
    return SchemaByIDs;
  },

  /**
   * validate and build filter from request
   * config?: { filter, sort, projection? }
   *   projection: the fields when the request does not ask for some, e.g. { schedules: 0 } all of them without schedules
   * return { status, value: { filter, projection, limit, skip, sort } }
   */
  buildFilterFromReq: async (req, config, _ctx) => {
    try {
      // convert query to mongo build
      let filter = Aqp(req.query, {
        projectionKey: 'projection',
      });

      // _id: 0
      filter.projection ??= { ...config?.projection };
      filter.projection['_id'] = 0;

      // the projection: fields to include (1) or not (0) only, it can be written as json and have expressions otherwise
      if (!Utils.hasValidFields(filter.projection, [0, 1])) {
        return Utils.invalid('"projection" must have only field names', _ctx);
      }

      // the limit: a whole number from 1, or -1 / 0 / none for all (the UI sends -1 for "All"), at most MaxLimit; a
      // negative limit would give one object (MongoDB reads it as "one batch")
      const limit = filter.limit ?? -1;
      if (!Number.isInteger(limit) || limit < -1) {
        return Utils.invalid('"limit" must be a whole number from 1, or -1 for all', _ctx);
      }

      filter.limit = limit <= 0 ? Constants.MaxLimit : Math.min(limit, Constants.MaxLimit);

      // the skip: a whole number from 0
      const skip = filter.skip ?? 0;
      if (!Number.isInteger(skip) || skip < 0) {
        return Utils.invalid('"skip" must be a whole number from 0', _ctx);
      }

      filter.skip = skip;
      filter.sort = filter.sort || config?.sort;

      // the count: up to CountLimit, and one more to know that there are more, whatever the page asked, e.g.
      //   limit=50&skip=0 -> counts up to 1001; limit=50&skip=2000 -> up to 1001 too
      filter.countLimit = Constants.CountLimit + 1;

      // the sort: fields, ascending (1) or descending (-1) only
      if (!Utils.hasValidFields(filter.sort, [1, -1])) {
        return Utils.invalid('"sort" must have only field names', _ctx);
      }

      // convert multi fields into OR fields
      filter.filter = Utils.convertFilter(filter.filter, _ctx);

      // use config to validate filter
      if (config) {
        // create a Joi validator and add searchFields, searchValue (only strings so far)
        const validator = Utils.getValidator(config, _ctx);
        const v = validator.validate(filter.filter);
        if (v.error) {
          return CommonUtils.getSchemaValidationError(v, filter.filter, _ctx);
        }
      }

      // no filter: all the objects; nothing is checked in them, so the objects that a page skips are not read, only
      // their entries in the index of the sort (a filter like "the id exists" reads each one of them)
      if (!filter.filter.$and.length) {
        filter.filter = {};
      }

      return { status: 200, value: filter };
    } catch (e) {
      console.log(
        `\nFailed to build mongo filter from ${JSON.stringify(
          req?.quey,
          CommonUtils.stringifyFilter,
          2
        )}. Error: ${CommonUtils.getLogError(e)}`
      );

      return {
        status: 400,
        error: {
          message: `Failed to convert query to filter. ${e.message}`,
          error: e,
        },
      };
    }
  },

  /**
   * the meta of a list: always 200 (a page of a list is not a partial answer: the meta says where it is), e.g.
   *   1001 counted with countLimit 1001 -> { count: 1000, moreThanCount: true } (the UI shows "1000+")
   *   37 counted -> { count: 37, moreThanCount: false }
   * filter: { limit, skip, sort, countLimit? } (buildFilterFromReq)
   */
  getMetaInfo: (filter, count, _ctx) => {
    // the count stopped at its limit: there are more objects than it says
    const moreThanCount = !!filter.countLimit && count >= filter.countLimit;

    // success
    return {
      status: 200,
      meta: {
        count: moreThanCount ? filter.countLimit - 1 : count,
        moreThanCount,
        limit: filter.limit,
        skip: filter.skip,
        sort: filter.sort,
      },
    };
  },
};

module.exports = { ...Public, Constants };
