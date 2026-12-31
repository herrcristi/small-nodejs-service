const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersService = require('../../../services/users/users.service.js');

describe('Users Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * getAll with success
   */
  it('should getAll with success', async () => {
    const testUsers = _.cloneDeep(TestConstants.Users);

    // stub
    let stubBase = sinon.stub(DbOpsUtils, 'getAll').callsFake(() => {
      console.log(`\nDbOpsUtils.getAll called\n`);
      return { status: 200, value: testUsers };
    });

    // call
    let res = await UsersService.getAll({}, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(res).to.deep.equal({
      status: 200,
      value: testUsers,
    });

    // case: the options of the read (the user of a login, of an invite: the primary)
    const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
    await UsersService.getAll({}, _ctx, options);
    chai.expect(stubBase.secondCall.args[3]).to.deep.equal(options);
  }).timeout(10000);

  /**
   * a school and a role are one condition: the users that have the role in this school, also for their count
   */
  it('should get the users that have a role in a school', async () => {
    // stub
    const stubGetAll = sinon.stub(DbOpsUtils, 'getAll').resolves({ status: 200, value: [] });
    const stubGetAllCount = sinon.stub(DbOpsUtils, 'getAllCount').resolves({ status: 200, value: 0 });

    const school = { 'schools.id': 'school1' };
    const role = { 'schools.roles': 'admin' };
    const nextIDs = { id: { $gt: 'jane' } };
    const hasRole = { schools: { $elemMatch: { id: 'school1', roles: 'admin' } } };
    const cases = [
      { conditions: [school, role], expected: [hasRole] },
      { conditions: [role, nextIDs, school], expected: [hasRole, nextIDs] },

      // the other filters stay as they are
      { conditions: [school, nextIDs], expected: [school, nextIDs] },
      { conditions: [role], expected: [role] },
      { conditions: [school, { 'schools.roles': { $ne: 'admin' } }] },
      { conditions: [{ 'schools.id': { $in: ['school1', 'school2'] } }, role] },
      { conditions: [{ $or: [school, role] }] },
    ];
    for (const { conditions, expected = conditions } of cases) {
      // call
      const filter = { filter: { $and: conditions }, projection: { _id: 0, id: 1 }, sort: { id: 1 } };
      await UsersService.getAll(filter, _ctx);
      await UsersService.getAllCount(filter, _ctx);

      // check
      const expectedFilter = { ...filter, filter: { $and: expected } };
      chai.expect(stubGetAll.lastCall.args[1]).to.deep.equal(expectedFilter);
      chai.expect(stubGetAllCount.lastCall.args[1]).to.deep.equal(expectedFilter);
      chai.expect(filter.filter.$and).to.deep.equal(conditions); // the one of the caller is not changed
    }

    // no filter
    for (const filter of [{ filter: {} }, {}, null]) {
      await UsersService.getAll(filter, _ctx);
      chai.expect(stubGetAll.lastCall.args[1]).to.deep.equal(filter);
    }
  }).timeout(10000);
});
