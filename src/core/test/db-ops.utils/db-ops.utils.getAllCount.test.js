const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');
const fs = require('fs');

const DbOpsUtils = require('../../utils/db-ops.utils.js');

describe('DB-Ops Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  const config = {
    serviceName: 'service',
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * getAllCount success
   */
  it('should getAllCount with success', async () => {
    let filter = {
      filter: {},
      projection: { _id: 0 },
      limit: 0,
      skip: 0,
      sort: { id: 1 },
    };

    let collection = {};
    collection.countDocuments = sinon.stub().returns(5);

    // call
    let res = await DbOpsUtils.getAllCount({ ...config, collection }, filter, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    delete res.time;

    // check
    chai.expect(collection.countDocuments.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: 5,
    });
    chai.expect(collection.countDocuments.args[0][1]).to.not.have.property('limit');
  }).timeout(10000);

  /**
   * getAllCount with a limit: the count stops there (a list does not count a whole large collection)
   */
  it('should getAllCount with a count limit', async () => {
    let filter = { filter: { status: 'active' }, countLimit: 1001 };

    let collection = {};
    collection.countDocuments = sinon.stub().returns(1001);

    // call
    let res = await DbOpsUtils.getAllCount({ ...config, collection }, filter, _ctx);

    // check: the limit is given to the count, without one there is none (previous test)
    chai.expect(collection.countDocuments.args[0][0]).to.deep.equal({ status: 'active' });
    chai.expect(collection.countDocuments.args[0][1].limit).to.equal(1001);
    chai.expect(res.value).to.equal(1001);
  }).timeout(10000);

  /**
   * getAllCount exception
   */
  it('should getAllCount exception', async () => {
    let filter = {
      filter: {},
      projection: { _id: 0 },
      limit: 0,
      skip: 0,
      sort: { id: 1 },
    };

    let collection = {};
    collection.countDocuments = sinon.stub().throws('Test exception');

    // call
    let res = await DbOpsUtils.getAllCount({ ...config, collection }, filter, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);
    delete res.time;

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(res.error.message.toString()).to.include('Test exception');
  }).timeout(10000);
});
