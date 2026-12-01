const _ = require('lodash');
const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ReferencesUtils = require('../../../core/utils/base-service.references.utils.js');

const TestConstants = require('../../test-constants.js');
const UsersConstants = require('../../../services/users/users.constants.js');
const UsersService = require('../../../services/users/users.service.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');

describe('Users Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users', userID: 'user1' };

  // the versions that the user read and accepts (all the checkboxes)
  const versions = _.mapValues(UsersConstants.Agreements, (agreement) => agreement.version);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the user accepts the agreements: each one is kept on the user with its version, its date and the time of the
   * acceptance, with its event (which versions) and the modified notification
   */
  it('should post the agreements of a user', async () => {
    const testUser = _.cloneDeep(TestConstants.Users[0]);

    // stub
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    const stubBase = sinon.stub(DbOpsUtils, 'put').callsFake(async (config, objID, objInfo) => {
      return { status: 200, value: { ...testUser, ...objInfo } };
    });
    const stubEvent = sinon.stub(EventsRest, 'raiseEventForObject').resolves();
    const stubNotification = sinon.stub(UsersRest, 'raiseNotification').resolves();

    // call
    const res = await UsersService.postAgreements(testUser.id, versions, _ctx);

    // check: written on the user (each agreement with its version, its date and when), its event and notification
    chai.expect(res.status).to.equal(200);
    chai.expect(stubBase.callCount).to.equal(1);
    chai.expect(stubBase.firstCall.args[1]).to.equal(testUser.id);
    const written = stubBase.firstCall.args[2].agreements;
    chai.expect(Object.keys(written)).to.deep.equal(Object.keys(UsersConstants.Agreements));
    for (const [name, agreement] of Object.entries(UsersConstants.Agreements)) {
      chai.expect(_.omit(written[name], 'acceptedAt')).to.deep.equal(agreement);
      chai.expect(new Date(written[name].acceptedAt).toISOString()).to.equal(written[name].acceptedAt);
    }
    chai.expect(stubEvent.firstCall.args[1]).to.equal('postAgreements');
    chai.expect(stubEvent.firstCall.args[3]).to.deep.equal({ agreements: written });
    chai.expect(stubNotification.callCount).to.equal(1);
    chai.expect(res.value.id).to.equal(testUser.id); // the default projection of the user
  }).timeout(10000);

  /**
   * only the user itself accepts its agreements, all of them, each in its current version (a document changed after it
   * was read is refused): nothing is written otherwise
   */
  it('should post the agreements fail', async () => {
    // stub
    const stubBase = sinon.stub(DbOpsUtils, 'put').resolves({ status: 200, value: {} });

    // case: another user (an admin, a portal admin): refused
    const resOther = await UsersService.postAgreements('user2', versions, _ctx);
    chai.expect(resOther.status).to.equal(403);
    chai.expect(resOther.error.message).to.equal('Only the user itself accepts its agreements');

    // case: none, not all of them, not a version, an unknown agreement
    for (const wrong of [
      undefined,
      {},
      _.omit(versions, 'terms'),
      { ...versions, privacy: 'one' },
      { ...versions, other: 1 },
    ]) {
      const res = await UsersService.postAgreements('user1', wrong, _ctx);
      chai.expect(res.status, JSON.stringify(wrong)).to.equal(400);
    }

    // case: an older version (the document changed after it was read)
    const resOld = await UsersService.postAgreements('user1', { ...versions, eula: versions.eula - 1 }, _ctx);
    chai.expect(resOld.status).to.equal(400);
    chai.expect(resOld.error.message).to.include('The documents were changed, read them again');

    // check: nothing written
    chai.expect(stubBase.callCount).to.equal(0);

    // case: the write fails
    sinon.stub(ReferencesUtils, 'populateReferences').resolves({ status: 200, value: true });
    stubBase.resolves({ status: 500, error: { message: 'Database failure' } });
    const resFail = await UsersService.postAgreements('user1', versions, _ctx);
    chai.expect(resFail.status).to.equal(500);
  }).timeout(10000);
});
