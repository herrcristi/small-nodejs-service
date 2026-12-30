const chai = require('chai');
const sinon = require('sinon');

const axios = require('axios');
const MockAdapter = require('axios-mock-adapter');

const DbOpsUtils = require('../../utils/db-ops.utils.js');
const JwtUtils = require('../../utils/jwt.utils.js');
const RestCommsUtils = require('../../utils/rest-communications.utils.js');

describe('Rest Communications Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Service' };
  const options = { chunkSize: 2, readPreference: DbOpsUtils.Constants.ReadPrimary };
  let currentConfig = null;
  let mockAxios = null;

  before(async function () {});

  beforeEach(async function () {
    mockAxios = new MockAdapter(axios);
    currentConfig = await RestCommsUtils.getConfig();
    sinon.stub(JwtUtils, 'encrypt').returns({ status: 200, value: 's2stoken' });
  });

  afterEach(async function () {
    mockAxios?.restore();
    sinon.restore();
    RestCommsUtils.init(currentConfig);
  });

  after(async function () {});

  /**
   * a service of the same process: some objects each time, after the last id, until none is left
   */
  it('should enum all the objects of a local service', async () => {
    // stub: 3 groups, 2 at a time
    const getAll = sinon.stub();
    getAll.onCall(0).resolves({ status: 200, value: [{ id: '1' }, { id: '2' }] });
    getAll.onCall(1).resolves({ status: 200, value: [{ id: '3' }] });
    getAll.onCall(2).resolves({ status: 200, value: [] });
    await RestCommsUtils.init({ local: { groups: { getAll } } });

    // call
    const iterator = {};
    const chunks = [];
    for (let i = 0; i < 3; i++) {
      const res = await RestCommsUtils.enumAll('groups', 'projection=id', iterator, _ctx, options);
      chai.expect(res.status).to.equal(200);
      chunks.push(res.value.map(({ id }) => id));
    }

    // check: the objects, and where each read starts (an id of digits is a text)
    chai.expect(chunks).to.deep.equal([['1', '2'], ['3'], []]);
    const filters = getAll.args.map(([{ filter, limit, skip, sort }]) => ({ filter, limit, skip, sort }));
    chai.expect(filters).to.deep.equal([
      { filter: {}, limit: 2, skip: 0, sort: { id: 1 } },
      { filter: { $and: [{ id: { $gt: '2' } }] }, limit: 2, skip: 0, sort: { id: 1 } },
      { filter: { $and: [{ id: { $gt: '3' } }] }, limit: 2, skip: 0, sort: { id: 1 } },
    ]);

    // the options of the read, without the size of the chunk
    chai.expect(getAll.args[0][2]).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });
  }).timeout(10000);

  /**
   * a service of another process; a failed call is returned, and the same objects are asked again the next time
   */
  it('should enum all the objects over REST', async () => {
    const rest = { groups: { protocol: 'http', host: 'localhost', port: 8099, path: '/api/v1/groups' } };
    await RestCommsUtils.init({ local: {}, rest, s2sPass: 'pass', issuer: 'issuer', origin: 'http://localhost' });

    // stub: one chunk, a refusal, the end
    mockAxios
      .onAny()
      .replyOnce(200, { data: [{ id: 'A' }, { id: 'B' }], meta: {} })
      .onAny()
      .replyOnce(400, {})
      .onAny()
      .replyOnce(200, { data: [], meta: {} });

    // call
    const iterator = {};
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push(await RestCommsUtils.enumAll('groups', 'projection=id', iterator, _ctx, options));
    }

    // check
    chai.expect(results.map(({ status, value }) => [status, value])).to.deep.equal([
      [200, [{ id: 'A' }, { id: 'B' }]],
      [400, undefined],
      [200, []],
    ]);
    const queries = mockAxios.history.get.map(({ url }) => url.split('?')[1]);
    chai
      .expect(queries)
      .to.deep.equal([
        'projection=id&limit=2&sort=id',
        'projection=id&limit=2&sort=id&id>string(B)',
        'projection=id&limit=2&sort=id&id>string(B)',
      ]);
  }).timeout(10000);
});
