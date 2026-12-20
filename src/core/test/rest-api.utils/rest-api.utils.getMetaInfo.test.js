const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

// due to 'require() of ES modules is not supported'
let querystring = null;
const loadEsOnlyModules = async () => {
  querystring = (await import('query-string')).default;
};

const RestApiUtils = require('../../utils/rest-api.utils.js');

describe('Rest Api Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  before(async function () {
    await loadEsOnlyModules();
  });

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * getMetaInfo full
   */
  it('should getMetaInfo full', async () => {
    let count = 20;

    let filter = {
      filter: {},
      projection: { _id: 0 },
      limit: 0,
      skip: 0,
      sort: {},
    };

    // call
    let res = RestApiUtils.getMetaInfo(filter, count, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      meta: {
        count,
        moreThanCount: false,
        limit: filter.limit,
        skip: filter.skip,
        sort: filter.sort,
      },
    });
  }).timeout(10000);

  /**
   * getMetaInfo of a page: 200 too (not 206), the meta says where the page is
   */
  it('should getMetaInfo partial', async () => {
    let count = 20;

    let filter = {
      filter: {},
      projection: { _id: 0 },
      limit: 1,
      skip: 0,
      sort: {},
      countLimit: RestApiUtils.Constants.CountLimit + 1,
    };

    // call
    let res = RestApiUtils.getMetaInfo(filter, count, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      meta: {
        count,
        moreThanCount: false,
        limit: filter.limit,
        skip: filter.skip,
        sort: filter.sort,
      },
    });
  }).timeout(10000);

  /**
   * getMetaInfo when the count stopped at its limit: more objects than counted ("1000+"), also for a page further
   */
  it('should getMetaInfo more than count', async () => {
    let filter = {
      filter: {},
      projection: { _id: 0 },
      limit: 50,
      skip: 2000,
      sort: {},
      countLimit: RestApiUtils.Constants.CountLimit + 1,
    };

    // call: the count stopped at 1001
    let res = RestApiUtils.getMetaInfo(filter, 1001, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      meta: {
        count: 1000,
        moreThanCount: true,
        limit: filter.limit,
        skip: filter.skip,
        sort: filter.sort,
      },
    });
  }).timeout(10000);

  /**
   * getMetaInfo with exactly the limit of the count: not more
   */
  it('should getMetaInfo with count at the limit', async () => {
    let filter = { filter: {}, limit: 50, skip: 0, sort: {}, countLimit: RestApiUtils.Constants.CountLimit + 1 };

    // call: 1000 objects
    let res = RestApiUtils.getMetaInfo(filter, 1000, _ctx);

    // check
    chai.expect(res.meta.count).to.equal(1000);
    chai.expect(res.meta.moreThanCount).to.equal(false);
  }).timeout(10000);
});
