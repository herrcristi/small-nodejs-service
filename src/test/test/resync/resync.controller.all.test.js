const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const TestConstants = require('../../test-constants.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncService = require('../../../services/resync/resync.service.js');
const ResyncReferencesService = require('../../../services/resync/resync.references.service.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Resync Controller', function () {
  const fail = { status: 400, error: { message: 'Test error message', error: new Error('Test error') } };
  const resyncInfo = { referenceServiceName: 'classes', referenceIDs: ['math'] };

  // the routes: the service and its function that each one calls, and its parameters
  const saved = { serviceName: 'classes', targetServiceName: 'students', objs: [{ id: 'math' }] };
  const routes = [
    { path: ResyncConstants.ApiPath, service: ResyncService, fn: 'startResyncAllSchools', params: [] },
    { path: `${ResyncConstants.ApiPath}/school1`, service: ResyncService, fn: 'resyncOneSchool', params: ['school1'] },
    { path: ResyncConstants.ApiPathInternal, service: ResyncService, fn: 'post', body: saved, params: [saved] },
    {
      path: `${ResyncConstants.ApiPathInternal}/notifications`,
      service: ResyncReferencesService,
      fn: 'notification',
      body: { serviceName: 'schools' },
      params: [{ serviceName: 'schools' }],
    },
  ];

  // the calls of the resync service to the services that keep references, and to the logins
  for (const name of ['users', 'users-auth', 'admins', 'students', 'professors', 'groups', 'schedules']) {
    const service = require(`../../../services/${name}/${name}.references.service.js`);
    const constants = require(`../../../services/${name}/${name}.constants.js`);
    const path = `${constants.ApiPathInternal}/resync`;
    routes.push({ path, service, fn: 'resync', body: resyncInfo, params: [resyncInfo] });
  }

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
   * each route calls its function and answers with its result, with its failure, or with 500 when it throws
   */
  it('should answer with the result of the service', async () => {
    for (const { path, service, fn, body, params } of routes) {
      const call = async () =>
        await supertest(TestConstants.WebServer).post(path).set('Origin', TestConstants.WebServer).send(body);

      const stub = sinon.stub(service, fn).resolves({ status: 202, value: { id: 'school1' } });
      let res = await call();
      chai.expect([res.status, res.body], path).to.deep.equal([202, { id: 'school1' }]);
      chai.expect(stub.firstCall.args.slice(0, -1), path).to.deep.equal(params);

      stub.resolves(fail);
      res = await call();
      chai.expect(res.status, path).to.equal(400);

      stub.rejects(new Error('Test error'));
      res = await call();
      chai.expect(res.status, path).to.equal(500);
    }
  }).timeout(10000);
});
