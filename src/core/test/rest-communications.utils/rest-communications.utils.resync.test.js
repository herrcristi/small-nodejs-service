const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const RestCommsUtils = require('../../utils/rest-communications.utils.js');

describe('Rest Communications Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const resyncInfo = { referenceServiceName: 'classes', referenceIDs: ['math'] };
  let currentConfig = null;
  let mockAxios = null;

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    currentConfig = await RestCommsUtils.getConfig();
  });

  afterEach(async function () {
    mockAxios.restore();
    sinon.restore();
    await RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * a resync of a service of this process, or over REST: it answers before its work; a call that failed is not sent again
   * here: the resync service reads the job, then does it later
   */
  it('should call resync local and remote', async () => {
    // local
    const resync = sinon.stub().resolves({ status: 202, value: { id: 'J1' } });
    await RestCommsUtils.init({ ...currentConfig, local: { students: { resync } } });
    chai
      .expect(await RestCommsUtils.resync('students', resyncInfo, _ctx))
      .to.deep.equal({ status: 202, value: { id: 'J1' } });
    chai.expect(resync.firstCall.args).to.deep.equal([resyncInfo, _ctx]);

    // remote
    const rest = { students: { protocol: 'http', host: 'localhost', port: 1234, path: '/api/internal_v1/students' } };
    await RestCommsUtils.init({ ...currentConfig, local: {}, rest });
    const url = 'http://localhost:1234/api/internal_v1/students/resync';
    mockAxios.onPost(url).replyOnce(202, { id: 'J1' });
    chai
      .expect(await RestCommsUtils.resync('students', resyncInfo, _ctx))
      .to.deep.equal({ status: 202, value: { id: 'J1' } });
    chai.expect(JSON.parse(mockAxios.history.post[0].data)).to.deep.equal(resyncInfo);

    // a failure: once
    for (const status of [500, 503]) {
      mockAxios.resetHistory();
      mockAxios.onPost(url).reply(status, {});
      const res = await RestCommsUtils.resync('students', resyncInfo, _ctx);
      chai.expect(res.status).to.equal(status);
      chai.expect(mockAxios.history.post).to.have.length(1);
    }
  }).timeout(10000);
});
