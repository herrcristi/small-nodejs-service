const chai = require('chai');
const sinon = require('sinon');
const supertest = require('supertest');

const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const TestConstants = require('../../test-constants.js');
const CacheConstants = require('../../../services/cache/cache.constants.js');
const CacheService = require('../../../services/cache/cache.service.js');

describe('Cache Controller', function () {
  const path = CacheConstants.ApiPathInternal;
  // the three routes: the call and the function of the service
  const routes = [
    { method: 'post', url: `${path}/classes/read`, body: { ids: ['math'] }, fn: 'getAllByIDs', args: ['classes'] },
    { method: 'put', url: `${path}/classes`, body: { objects: [{ id: 'math' }] }, fn: 'put', args: ['classes'] },
    { method: 'post', url: `${path}/notifications`, body: { serviceName: 'classes' }, fn: 'notification', args: [] },
  ];

  // a call as the ones of the application: with its origin
  const send = (method, url, body) => {
    return supertest(TestConstants.WebServer)[method](url).set('Origin', TestConstants.WebServer).send(body);
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the routes give their values to the service and answer what it answers
   */
  it('should call the service', async () => {
    // stub: the call of another service
    sinon.stub(RestCommsUtils, 'restValidation').returns({ status: 200, value: {} });
    for (const { method, url, body, fn, args } of routes) {
      const stubService = sinon.stub(CacheService, fn).resolves({ status: 200, value: { result: fn } });

      // call
      const res = await send(method, url, body);

      // check
      chai.expect(res.status, fn).to.equal(200);
      chai.expect(res.body, fn).to.deep.equal({ result: fn });
      chai.expect(stubService.firstCall.args.slice(0, -1), fn).to.deep.equal([...args, body]);
    }
  }).timeout(10000);

  /**
   * an error of the service, or an exception
   */
  it('should answer the errors of the service', async () => {
    sinon.stub(RestCommsUtils, 'restValidation').returns({ status: 200, value: {} });
    for (const { method, url, body, fn } of routes) {
      const error = { message: 'Missing tenant', error: new Error('Missing tenant') };
      const stubService = sinon.stub(CacheService, fn).resolves({ status: 400, error });
      chai.expect((await send(method, url, body)).status, fn).to.equal(400);

      stubService.rejects(new Error('Test exception'));
      chai.expect((await send(method, url, body)).status, fn).to.equal(500);
    }
  }).timeout(10000);

  /**
   * only the services call the cache: without a service token it is refused, and it has no public route
   */
  it('should refuse a call that is not from a service', async () => {
    const stubServices = routes.map(({ fn }) => sinon.stub(CacheService, fn));
    for (const { method, url, body } of routes) {
      chai.expect((await send(method, url, body)).status, url).to.equal(401);
      chai.expect((await send(method, url.replace('internal_v1', 'v1'), body)).status, url).to.equal(404);
    }
    stubServices.forEach((stubService) => chai.expect(stubService.callCount).to.equal(0));
  }).timeout(10000);
});
