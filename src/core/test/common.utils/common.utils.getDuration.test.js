const sinon = require('sinon');
const chai = require('chai');

const CommonUtils = require('../../utils/common.utils.js');

describe('Common Utils', function () {
  afterEach(async function () {
    sinon.restore();
  });

  /**
   * the duration from a moment, a whole number of milliseconds
   */
  it('should getDuration', async () => {
    // stub
    const stubNow = sinon.stub(performance, 'now');
    stubNow.onFirstCall().returns(1000.2);
    stubNow.onSecondCall().returns(1250.9);

    // call
    const startTime = CommonUtils.getStartTime();
    const res = CommonUtils.getDuration(startTime);

    // check
    chai.expect(res).to.equal(251);
  }).timeout(10000);

  /**
   * the clock is set back while something is measured: the duration is still the real one (never negative)
   */
  it('should getDuration with a clock that is set back', async () => {
    // stub: the clock is 2 seconds back after the start
    const now = Date.now();
    const clock = sinon.useFakeTimers({ now, toFake: ['Date'] });

    // call
    const startTime = CommonUtils.getStartTime();
    clock.setSystemTime(now - 2000);
    const res = CommonUtils.getDuration(startTime);
    const resClock = Date.now() - now;
    clock.restore();

    // check
    chai.expect(resClock).to.equal(-2000);
    chai.expect(res).to.be.within(0, 1000);
  }).timeout(10000);
});
