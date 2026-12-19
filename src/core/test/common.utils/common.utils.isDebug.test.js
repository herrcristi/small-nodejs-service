const assert = require('assert');
const chai = require('chai');
const sinon = require('sinon');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the debug mode of the tests: the application set it at its start (SMALL_API_DEBUG=1)
   */
  it('should be debug in test env', async () => {
    // call
    let res = CommonUtils.isDebug();
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.equal(true);
  }).timeout(10000);

  /**
   * set by the application: true turns it on, any other value off; the environment does not change it
   */
  it('should be nondebug unless the application sets it', async () => {
    const saved = CommonUtils.isDebug();
    try {
      // case: off, also with NODE_ENV dev (the environment is read by the application, never here)
      sinon.stub(process, 'env').value({ NODE_ENV: 'dev', SMALL_API_DEBUG: '1' });
      CommonUtils.setDebug(false);
      chai.expect(CommonUtils.isDebug()).to.equal(false);

      // case: only true turns it on
      for (const value of ['1', 'true', 1, undefined]) {
        CommonUtils.setDebug(value);
        chai.expect(CommonUtils.isDebug()).to.equal(false);
      }
      CommonUtils.setDebug(true);
      chai.expect(CommonUtils.isDebug()).to.equal(true);
    } finally {
      CommonUtils.setDebug(saved);
    }
  }).timeout(10000);
});
