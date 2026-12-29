const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const RestApiUtils = require('../../../core/utils/rest-api.utils.js');
const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const TestConstants = require('../../test-constants.js');
const JobsConstants = require('../../../services/jobs/jobs.constants.js');
const JobsService = require('../../../services/jobs/jobs.service.js');
const JobsReferencesService = require('../../../services/jobs/jobs.references.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Jobs Controller', function () {
  const fail = { status: 400, error: { message: 'Test error message', error: new Error('Test error') } };

  // the routes: the function of the service that each one calls, and its parameters
  const routes = [
    { method: 'get', path: JobsConstants.ApiPath, fn: 'getAllForReq' },
    { method: 'get', path: `${JobsConstants.ApiPath}/job1`, fn: 'getOne', params: ['job1', { _id: 0 }] },
    {
      method: 'post',
      path: JobsConstants.ApiPathInternal,
      fn: 'post',
      body: { jobType: 'resync', innerJobs: [{ titleID: 'students' }] },
      params: [{ jobType: 'resync', innerJobs: [{ titleID: 'students' }] }],
    },
    {
      method: 'put',
      path: `${JobsConstants.ApiPathInternal}/students1`,
      fn: 'put',
      body: { percentage: 40 },
      params: ['students1', { percentage: 40 }],
    },
    {
      method: 'patch',
      path: `${JobsConstants.ApiPathInternal}/students1`,
      fn: 'patch',
      body: { set: { percentage: 40 } },
      params: ['students1', { set: { percentage: 40 } }],
    },
    {
      method: 'put',
      path: `${JobsConstants.ApiPath}/job1/state`,
      fn: 'putState',
      body: { state: 'cancelled' },
      params: ['job1', { state: 'cancelled' }],
    },
    {
      method: 'patch',
      path: `${JobsConstants.ApiPath}/job1/state`,
      fn: 'patchState',
      body: { set: { state: 'cancelled' } },
      params: ['job1', { set: { state: 'cancelled' } }],
    },
    {
      method: 'post',
      path: `${JobsConstants.ApiPathInternal}/notifications`,
      service: JobsReferencesService,
      fn: 'notification',
      body: { serviceName: 'schools' },
      params: [{ serviceName: 'schools' }],
    },
  ];

  /**
   * call a route
   */
  const callRoute = async ({ method, path, body }) => {
    const request = supertest(TestConstants.WebServer)[method](path).set('Origin', TestConstants.WebServer);
    return await (body ? request.send(body) : request);
  };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(UsersAuthRest, 'validate').resolves({ status: 200, value: { userID: 'user1', username: 'jane' } });
    sinon.stub(RestCommsUtils, 'restValidation').returns({ status: 200, value: {} });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * each route calls its function of the service with the parameters of the request, and answers its result
   */
  it('should call the service with success', async () => {
    for (const route of routes) {
      const label = `${route.method} ${route.path}`;

      // stub
      const stubService = sinon
        .stub(route.service || JobsService, route.fn)
        .resolves({ status: 200, value: { id: 'job1' } });

      // call
      const res = await callRoute(route);

      // check
      chai.expect(res.status, label).to.equal(200);
      chai.expect(res.body, label).to.deep.equal({ id: 'job1' });
      chai.expect(stubService.callCount, label).to.equal(1);
      if (route.params) {
        const params = stubService.firstCall.args.slice(0, -1); // without the _ctx
        chai.expect(params, label).to.deep.equal(route.params);
      }
      stubService.restore();
    }
  }).timeout(10000);

  /**
   * a failure of the service, or an exception: the error is answered
   */
  it('should answer the failures of the service', async () => {
    for (const route of routes) {
      const label = `${route.method} ${route.path}`;
      const stubService = sinon.stub(route.service || JobsService, route.fn);

      // case: refused
      stubService.resolves(fail);
      const res = await callRoute(route);
      chai.expect(res.status, label).to.equal(400);
      chai.expect(res.body.error, label).to.include('Test error message');

      // case: an exception
      stubService.rejects(new Error('Test exception message'));
      const resException = await callRoute(route);
      chai.expect(resException.status, label).to.equal(500);
      chai.expect(resException.body.error, label).to.include('Test exception message');
      stubService.restore();
    }
  }).timeout(10000);

  /**
   * a projection that is not valid is refused, the job is not read
   */
  it('should getOne refuse a projection that is not valid', async () => {
    // stub
    sinon.stub(RestApiUtils, 'buildFilterFromReq').resolves(fail);
    const stubService = sinon.stub(JobsService, 'getOne');

    // call
    const res = await callRoute(routes[1]);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the jobs are created and updated only by the services: the only public change is a cancel (putState)
   */
  it('should have no public route that creates a job or changes its progress', async () => {
    const stubPost = sinon.stub(JobsService, 'post');
    const stubPut = sinon.stub(JobsService, 'put');
    const stubPatch = sinon.stub(JobsService, 'patch');

    // call
    const resPost = await callRoute({ method: 'post', path: JobsConstants.ApiPath, body: { jobType: 'resync' } });
    const path = `${JobsConstants.ApiPath}/students1`;
    const resPut = await callRoute({ method: 'put', path, body: { percentage: 40 } });
    const resPatch = await callRoute({ method: 'patch', path, body: { set: { percentage: 40 } } });

    // check
    chai.expect(resPost.status).to.equal(404);
    chai.expect(resPut.status).to.equal(404);
    chai.expect(resPatch.status).to.equal(404);
    chai.expect(stubPost.callCount + stubPut.callCount + stubPatch.callCount).to.equal(0);
  }).timeout(10000);
});
