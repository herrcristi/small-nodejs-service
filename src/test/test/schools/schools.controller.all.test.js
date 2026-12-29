const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');
const supertest = require('supertest');

const TestConstants = require('../../test-constants.js');
const SchoolsConstants = require('../../../services/schools/schools.constants.js');
const SchoolsService = require('../../../services/schools/schools.service.js');
const SchoolsReferencesService = require('../../../services/schools/schools.references.service.js');
const RestApiUtils = require('../../../core/utils/rest-api.utils.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const RestCommunicationsUtils = require('../../../core/utils/rest-communications.utils.js');

describe('Schools Controller', function () {
  before(async function () {});

  beforeEach(async function () {
    sinon.stub(UsersAuthRest, 'validate').callsFake((objInfo) => {
      console.log(`\nUsersAuthRest.validate called`);
      return { status: 200, value: { userID: 'user.id', username: 'user.email' } };
    });
    sinon.stub(RestCommunicationsUtils, 'restValidation').callsFake(() => {
      console.log(`\nRestCommunicationsUtils.restValidation called`);
      return { status: 200, value: {} };
    });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * getAll with success
   */
  it('should getAll with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);

    // stub
    let stubService = sinon.stub(SchoolsService, 'getAllForReq').callsFake(() => {
      console.log(`\nSchoolsService.getAllForReq called\n`);
      return {
        status: 200,
        value: {
          data: testSchools,
          meta: { count: testSchools.length, skip: 0, limit: 0 },
        },
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      data: [...testSchools],
      meta: {
        count: testSchools.length,
        limit: 0,
        skip: 0,
      },
    });
  }).timeout(10000);

  /**
   * getAll validation fail
   */
  it('should getAll validation fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);

    // stub
    sinon.restore(); // restore validation
    let stubValidate = sinon.stub(UsersAuthRest, 'validate').callsFake((objInfo) => {
      console.log(`\nUsersAuthRest.validate called`);
      return { status: 401, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    let stubService = sinon.stub(SchoolsService, 'getAllForReq').callsFake(() => {
      console.log(`\nSchoolsService.getAllForReq called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(401);
    chai.expect(stubValidate.callCount).to.equal(1);
    chai.expect(stubService.callCount).to.equal(0);
    chai.expect(res.body.error).to.include('Test error');
  }).timeout(10000);

  /**
   * getAll fail
   */
  it('should getAll fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);

    // stub
    let stubService = sinon.stub(SchoolsService, 'getAllForReq').callsFake(() => {
      console.log(`\nSchoolsService.getAllForReq called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * getAll fail exception
   */
  it('should getAll fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);

    // stub
    let stubService = sinon.stub(SchoolsService, 'getAllForReq').callsFake(() => {
      console.log(`\nSchoolsService.getAllForReq called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * getOne with success
   */
  it('should getOne with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'getOne').callsFake((objID, projection) => {
      console.log(`\nSchoolsService.getOne called ${JSON.stringify({ objID, projection }, null, 2)}\n`);
      chai.expect(objID).to.equal(testSchool.id);
      chai.expect(projection).to.deep.equal({ _id: 0 });
      return {
        status: 200,
        value: testSchool,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * getOne with success and projection
   */
  it('should getOne with success and projection', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'getOne').callsFake((objID, projection) => {
      console.log(`\nSchoolsService.getOne called ${JSON.stringify({ objID, projection }, null, 2)}\n`);
      chai.expect(objID).to.equal(testSchool.id);
      chai.expect(projection).to.deep.equal({ id: 1, name: 1, _id: 0 });
      return {
        status: 200,
        value: testSchool,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}/${testSchool.id}?projection=id,name`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * getOne fail buildFilterFromReq
   */
  it('should getOne fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubBuildFilter = sinon.stub(RestApiUtils, 'buildFilterFromReq').callsFake(() => {
      console.log(`\nRestApiUtils.buildFilterFromReq\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubBuildFilter.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * getOne fail getOne
   */
  it('should getOne fail getOne', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'getOne').callsFake(() => {
      console.log(`\nSchoolsService.getOne called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * getOne fail exception
   */
  it('should getOne fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'getOne').callsFake(() => {
      console.log(`\nSchoolsService.getOne called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .get(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * post with success
   */
  it('should post with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'post').callsFake(() => {
      console.log(`\nSchoolsService.post called\n`);
      return {
        status: 201,
        value: { ...testSchool },
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(201);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * post fail
   */
  it('should post fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'post').callsFake(() => {
      console.log(`\nSchoolsService.post called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * post fail exception
   */
  it('should post fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'post').callsFake(() => {
      console.log(`\nSchoolsService.post called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * delete with success
   */
  it('should delete with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'delete').callsFake(() => {
      console.log(`\nSchoolsService.delete called\n`);
      return {
        status: 200,
        value: testSchool,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .delete(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * delete fail
   */
  it('should delete fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'delete').callsFake(() => {
      console.log(`\nSchoolsService.delete called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .delete(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * delete fail exception
   */
  it('should delete fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'delete').callsFake(() => {
      console.log(`\nSchoolsService.delete called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .delete(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer);
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * put with success
   */
  it('should put with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'put').callsFake(() => {
      console.log(`\nSchoolsService.put called\n`);
      return {
        status: 200,
        value: testSchool,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * put fail
   */
  it('should put fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'put').callsFake(() => {
      console.log(`\nSchoolsService.put called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * put fail exception
   */
  it('should put fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'put').callsFake(() => {
      console.log(`\nSchoolsService.put called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .put(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...testSchool });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * patch with success
   */
  it('should patch with success', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'patch').callsFake(() => {
      console.log(`\nSchoolsService.patch called\n`);
      return {
        status: 200,
        value: testSchool,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ set: { ...testSchool } });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal({
      ...testSchool,
    });
  }).timeout(10000);

  /**
   * patch fail
   */
  it('should patch fail', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'patch').callsFake(() => {
      console.log(`\nSchoolsService.patch called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ set: { ...testSchool } });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * patch fail exception
   */
  it('should patch fail exception', async () => {
    const testSchools = _.cloneDeep(TestConstants.Schools);
    const testSchool = testSchools[0];

    // stub
    let stubService = sinon.stub(SchoolsService, 'patch').callsFake(() => {
      console.log(`\nSchoolsService.patch called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .patch(`${SchoolsConstants.ApiPath}/${testSchool.id}`)
      .set('Origin', TestConstants.WebServer)
      .send({ set: { ...testSchool } });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * notification with success
   */
  it('should do notification with success', async () => {
    const notifications = _.cloneDeep(TestConstants.SchoolsNotifications);
    const notif = notifications[0];

    // stub
    let stubService = sinon.stub(SchoolsReferencesService, 'notification').callsFake(() => {
      console.log(`\nSchoolsService.notification called\n`);
      return {
        status: 200,
        value: true,
      };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}/notifications`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...notif });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body).to.deep.equal(true);
  }).timeout(10000);

  /**
   * notification fail
   */
  it('should notification fail', async () => {
    const notifications = _.cloneDeep(TestConstants.SchoolsNotifications);
    const notif = notifications[0];

    // stub
    let stubService = sinon.stub(SchoolsReferencesService, 'notification').callsFake(() => {
      console.log(`\nSchoolsService.notification called\n`);
      return { status: 400, error: { message: 'Test error message', error: new Error('Test error').toString() } };
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}/notifications`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...notif });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(400);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * notification fail exception
   */
  it('should notification fail exception', async () => {
    const notifications = _.cloneDeep(TestConstants.SchoolsNotifications);
    const notif = notifications[0];

    // stub
    let stubService = sinon.stub(SchoolsReferencesService, 'notification').callsFake(() => {
      console.log(`\nSchoolsService.notification called\n`);
      throw new Error('Test error message');
    });

    // call
    let res = await supertest(TestConstants.WebServer)
      .post(`${SchoolsConstants.ApiPathInternal}/notifications`)
      .set('Origin', TestConstants.WebServer)
      .send({ ...notif });
    console.log(`\nTest returned: ${JSON.stringify(res?.body, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(500);
    chai.expect(stubService.callCount).to.equal(1);
    chai.expect(res.body.message).to.include('An unknown error has occured');
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * activate (internal) with success, fail, exception
   */
  it('should activate with success, fail and exception', async () => {
    const url = `${SchoolsConstants.ApiPathInternal}/school1/activate`;
    const call = () => supertest(TestConstants.WebServer).post(url).set('Origin', TestConstants.WebServer).send({});

    // success
    let stubService = sinon
      .stub(SchoolsService, 'activate')
      .callsFake(() => ({ status: 200, value: { id: 'school1' } }));
    let res = await call();
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal({ id: 'school1' });
    chai.expect(stubService.firstCall.args[0]).to.equal('school1');

    // fail
    stubService.callsFake(() => ({ status: 404, error: { message: 'Test error message' } }));
    res = await call();
    chai.expect(res.status).to.equal(404);
    chai.expect(res.body.error).to.include('Test error message');

    // exception
    stubService.callsFake(() => {
      throw new Error('Test error message');
    });
    res = await call();
    chai.expect(res.status).to.equal(500);
    chai.expect(res.body.error).to.include('Test error message');
  }).timeout(10000);

  /**
   * the settings of a school: get and put with success, fail, exception
   */
  it('should get and put the settings with success, fail and exception', async () => {
    const url = `${SchoolsConstants.ApiPath}/school1/settings`;
    const get = () => supertest(TestConstants.WebServer).get(url).set('Origin', TestConstants.WebServer);
    const put = (body) => supertest(TestConstants.WebServer).put(url).set('Origin', TestConstants.WebServer).send(body);

    // stub: the service
    const settings = { removedMembers: 'keep' };
    const stubGet = sinon.stub(SchoolsService, 'getSettings').resolves({ status: 200, value: settings });
    const stubPut = sinon.stub(SchoolsService, 'putSettings').resolves({ status: 200, value: settings });

    // case: success, for the school of the url, with the body
    let res = await get();
    chai.expect(res.status).to.equal(200);
    chai.expect(res.body).to.deep.equal(settings);
    chai.expect(stubGet.firstCall.args[0]).to.equal('school1');
    res = await put(settings);
    chai.expect(res.status).to.equal(200);
    chai.expect(stubPut.firstCall.args[0]).to.equal('school1');
    chai.expect(stubPut.firstCall.args[1]).to.deep.equal(settings);

    // case: fail
    stubGet.resolves({ status: 404, error: { message: 'Test error message' } });
    stubPut.resolves({ status: 400, error: { message: 'Test error message' } });
    res = await get();
    chai.expect(res.status).to.equal(404);
    res = await put({ removedMembers: 'other' });
    chai.expect(res.status).to.equal(400);

    // case: exception
    stubGet.throws(new Error('Test error message'));
    stubPut.throws(new Error('Test error message'));
    res = await get();
    chai.expect(res.status).to.equal(500);
    chai.expect(res.body.error).to.include('Test error message');
    res = await put(settings);
    chai.expect(res.status).to.equal(500);
  }).timeout(10000);
});
