const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const SchoolsService = require('../../../services/schools/schools.service.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');

describe('Schools Service', function () {
  // an admin of North High School, on its school
  const _ctx = {
    reqID: 'testReq',
    lang: 'en',
    tenantID: 'school1',
    userID: 'admin1',
    username: 'admin@testdomain.test',
  };
  const northSchool = { id: 'school1', name: 'North High School', type: 'school', status: 'disabled' };
  const wrongPassword = { status: 409, error: { message: 'The current password is not correct', error: new Error() } };

  beforeEach(async function () {
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    sinon.stub(EventsRest, 'raiseEventForObject');
    sinon.stub(SchoolsRest, 'raiseNotification');
  });

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * an admin disables its own school (PUT or PATCH): with its current password, checked by users-auth; the password is
   * not stored, nor in the event
   */
  it('should disable the own school with the current password', async () => {
    // stub: the password is right
    const stubCheck = sinon.stub(UsersAuthRest, 'checkPassword').resolves({ status: 200, value: true });
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { ...northSchool } });
    const stubPatch = sinon.stub(DbOpsUtils, 'patch').resolves({ status: 200, value: { ...northSchool } });

    // call: put
    const res = await SchoolsService.put('school1', { status: 'disabled', password: 'Passw0rd!' }, _ctx);

    // check: the password of the user of the request, the change without it
    chai.expect(res.status).to.equal(200);
    chai.expect(stubCheck.firstCall.args[0]).to.deep.equal({ password: 'Passw0rd!' });
    chai.expect(stubCheck.firstCall.args[1].username).to.equal('admin@testdomain.test');
    chai.expect(stubPut.firstCall.args[2]).to.deep.include({ status: 'disabled' });
    chai.expect(stubPut.firstCall.args[2]).to.not.have.property('password');
    chai.expect(EventsRest.raiseEventForObject.firstCall.args[3]).to.not.have.property('password');

    // call: patch
    const resPatch = await SchoolsService.patch(
      'school1',
      { set: { status: 'disabled' }, password: 'Passw0rd!' },
      _ctx
    );
    chai.expect(resPatch.status).to.equal(200);
    chai.expect(stubCheck.callCount).to.equal(2);
    chai.expect(stubPatch.firstCall.args[2].set.status).to.equal('disabled');
    chai.expect(stubPatch.firstCall.args[2]).to.not.have.property('password');
  }).timeout(10000);

  /**
   * without the current password: 400; a wrong one: 409 (users-auth); nothing is changed
   */
  it('should not disable the own school without the right password', async () => {
    // stub
    const stubCheck = sinon.stub(UsersAuthRest, 'checkPassword').resolves(wrongPassword);
    const stubPut = sinon.stub(DbOpsUtils, 'put');
    const stubPatch = sinon.stub(DbOpsUtils, 'patch');

    // case: no password
    const resPut = await SchoolsService.put('school1', { status: 'disabled' }, _ctx);
    chai.expect(resPut.status).to.equal(400);
    chai.expect(resPut.error.message).to.equal('The current password is required to disable the own school');
    const resPatch = await SchoolsService.patch('school1', { set: { status: 'disabled' } }, _ctx);
    chai.expect(resPatch.status).to.equal(400);
    chai.expect(stubCheck.callCount).to.equal(0);

    // case: a wrong password
    chai
      .expect(await SchoolsService.put('school1', { status: 'disabled', password: 'x' }, _ctx))
      .to.equal(wrongPassword);
    const resWrong = await SchoolsService.patch('school1', { set: { status: 'disabled' }, password: 'x' }, _ctx);
    chai.expect(resWrong).to.equal(wrongPassword);

    // case: only a password is not a change
    chai.expect((await SchoolsService.put('school1', { password: 'x' }, _ctx)).status).to.equal(400);
    chai.expect((await SchoolsService.patch('school1', { password: 'x' }, _ctx)).status).to.equal(400);

    // check: nothing changed
    chai.expect(stubPut.callCount).to.equal(0);
    chai.expect(stubPatch.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * no password for the other changes: another school disabled by a portal admin (the request of the portal school),
   * a rename or a school made active
   */
  it('should change a school without the password when it is not the disable of the own school', async () => {
    // stub
    const stubCheck = sinon.stub(UsersAuthRest, 'checkPassword');
    const stubPut = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: { ...northSchool } });

    // call: a portal admin disables school1, then makes it active; the admin renames its school
    const portalCtx = { ..._ctx, tenantID: 'portal-school' };
    chai.expect((await SchoolsService.put('school1', { status: 'disabled' }, portalCtx)).status).to.equal(200);
    chai.expect((await SchoolsService.put('school1', { status: 'active' }, portalCtx)).status).to.equal(200);
    chai.expect((await SchoolsService.put('school1', { name: 'North High' }, _ctx)).status).to.equal(200);

    // check: no password asked
    chai.expect(stubCheck.callCount).to.equal(0);
    chai.expect(stubPut.callCount).to.equal(3);
  }).timeout(10000);
});
