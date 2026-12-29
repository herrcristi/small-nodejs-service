const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const TestConstants = require('../../test-constants.js');

/**
 * the internal route of each service that reads some objects by their ids (RestCommsUtils.getAllByIDs)
 */
describe('Web Server get-by-ids', function () {
  const names = ['schools', 'users', 'events', 'admins', 'students', 'professors', 'classes', 'locations'];
  const servicesNames = [...names, 'groups', 'schedules'];
  const options = { readPreference: 'primary' };

  const call = async (name, body) => {
    return await supertest(TestConstants.WebServer)
      .post(`/api/internal_v1/${name}/get-by-ids`)
      .set('x-tenant-id', 'school1')
      .set('Origin', TestConstants.WebServer)
      .send(body);
  };

  const internalRoutes = process.env.SMALL_API_INTERNAL_ROUTES; // the one of the tests

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(RestCommsUtils, 'restValidation').returns({ status: 200, value: { options } });
  });

  afterEach(async function () {
    process.env.SMALL_API_INTERNAL_ROUTES = internalRoutes;
    sinon.restore();
  });

  after(async function () {});

  /**
   * the ids are in the body, the objects in the answer; read with the options of the service that calls
   */
  it('should get the objects of some ids', async () => {
    const ids = Array.from({ length: 5000 }, (value, index) => `00000000-0000-4000-8000-00000000${index}`);
    for (const name of servicesNames) {
      const service = require(`../../../services/${name}/${name}.service.js`);
      const stub = sinon.stub(service, 'getAllByIDs').resolves({ status: 200, value: [{ id: 'id1' }] });
      const res = await call(name, { ids, projection: { id: 1 } });
      chai.expect(res.status, name).to.equal(200);
      chai.expect(res.body, name).to.deep.equal({ data: [{ id: 'id1' }] });
      const [callIDs, projection, , callOptions] = stub.firstCall.args;
      chai.expect(callIDs, name).to.deep.equal(ids);
      chai.expect([projection, callOptions], name).to.deep.equal([{ id: 1 }, options]);

      // a failure of the service, or an exception
      stub.resolves({ status: 503, error: { message: 'Busy', error: new Error('Busy') } });
      chai.expect((await call(name, { ids: ['id1'], projection: {} })).status, name).to.equal(503);
      stub.rejects(new Error('Failed'));
      chai.expect((await call(name, { ids: ['id1'], projection: {} })).status, name).to.equal(500);
      stub.restore();
    }
  }).timeout(20000);

  /**
   * a request that is not valid: the service is not called; without the internal routes (all the services in one process)
   * it does not exist
   */
  it('should refuse the other requests', async () => {
    for (const name of servicesNames) {
      const service = require(`../../../services/${name}/${name}.service.js`);
      const stub = sinon.stub(service, 'getAllByIDs').resolves({ status: 200, value: [] });
      for (const body of [{}, { ids: [], projection: {} }, { ids: [{ $ne: 1 }], projection: {} }, { ids: ['id1'] }]) {
        chai.expect((await call(name, body)).status, name).to.equal(400);
      }
      delete process.env.SMALL_API_INTERNAL_ROUTES;
      chai.expect((await call(name, { ids: ['id1'], projection: {} })).status, name).to.equal(404);
      process.env.SMALL_API_INTERNAL_ROUTES = internalRoutes;
      chai.expect(stub.callCount, name).to.equal(0);
      stub.restore();
    }
  }).timeout(20000);
});
