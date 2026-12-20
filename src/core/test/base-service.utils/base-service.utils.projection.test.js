const chai = require('chai');
const sinon = require('sinon');

const BaseServiceUtils = require('../../utils/base-service.utils.js');

describe('Base Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * getProjection: the default projection and the fields the subscribers need (notifications.projection)
   */
  it('should getProjection with the fields of the notifications', async () => {
    // without notifications: the default
    let res = BaseServiceUtils.getProjection({}, _ctx);
    chai.expect(res).to.deep.equal(BaseServiceUtils.Constants.DefaultProjection);

    // with notifications: the fields set to 1 are added, the ones set to 0 are not
    res = BaseServiceUtils.getProjection({ notifications: { projection: { user: 1, email: 0 } } }, _ctx);
    chai.expect(res).to.deep.equal({ ...BaseServiceUtils.Constants.DefaultProjection, user: 1 });
  }).timeout(10000);

  /**
   * getProjectedResponse: the value of an answer with only the fields of the projection (default: DefaultProjection)
   */
  it('should getProjectedResponse with a projection and with the default', async () => {
    const r = { status: 201, value: { id: 'id1', name: 'name1', secret: 's', user: { id: 'u1' } } };

    // the projection asked
    let res = BaseServiceUtils.getProjectedResponse(r, { id: 1, user: 1 }, _ctx);
    chai.expect(res).to.deep.equal({ status: 201, value: { id: 'id1', user: { id: 'u1' } } });

    // the default
    res = BaseServiceUtils.getProjectedResponse(r, null, _ctx);
    chai.expect(res).to.deep.equal({ status: 201, value: { id: 'id1', name: 'name1' } });
  }).timeout(10000);
});
