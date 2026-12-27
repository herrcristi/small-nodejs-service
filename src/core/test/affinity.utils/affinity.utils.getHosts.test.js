const dns = require('dns');
const chai = require('chai');
const sinon = require('sinon');

const AffinityUtils = require('../../utils/affinity.utils.js');

/**
 * each test uses its own host name: the addresses of a host are kept for a while
 */
describe('Affinity Utils Get Hosts', function () {
  const ipv4 = (address) => ({ address, family: 4 });
  const users = Array.from({ length: 300 }, (item, index) => `user${index}`);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * a host with several pods: the same user always gets the same one, and the users are spread over all of them
   */
  it('should give the same pod to the same user', async () => {
    // stub: three pods, in another order at each lookup
    const pods = [ipv4('10.0.0.1'), ipv4('10.0.0.2'), ipv4('10.0.0.3')];
    sinon.stub(AffinityUtils.Constants, 'LookupInterval').value(0);
    let turn = 0;
    sinon.stub(dns.promises, 'lookup').callsFake(async () => {
      turn += 1;
      return [...pods.slice(turn % 3), ...pods.slice(0, turn % 3)];
    });

    // call: twice for each user
    const counts = {};
    for (const user of users) {
      const first = await AffinityUtils.getHosts('same-pod', user);
      const second = await AffinityUtils.getHosts('same-pod', user);
      chai.expect(second, user).to.deep.equal(first);
      chai.expect([...first].sort(), user).to.deep.equal(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
      counts[first[0]] = (counts[first[0]] || 0) + 1;
    }

    // check: about 100 users for each pod
    chai.expect(Object.keys(counts)).to.have.length(3);
    Object.values(counts).forEach((count) => chai.expect(count).to.be.within(60, 140));
  }).timeout(10000);

  /**
   * a pod that stops: only its users go to another one
   */
  it('should move only the users of a pod that stopped', async () => {
    // stub: three pods, then the second one is not there anymore
    sinon.stub(AffinityUtils.Constants, 'LookupInterval').value(0);
    const stubLookup = sinon.stub(dns.promises, 'lookup');
    stubLookup.resolves([ipv4('10.0.0.1'), ipv4('10.0.0.2'), ipv4('10.0.0.3')]);
    const before = new Map();
    for (const user of users) {
      before.set(user, await AffinityUtils.getHosts('stopped-pod', user));
    }
    stubLookup.resolves([ipv4('10.0.0.3'), ipv4('10.0.0.1')]);

    // check: the others keep their pod, its users go to the next one of their list
    for (const user of users) {
      const [host] = await AffinityUtils.getHosts('stopped-pod', user);
      const expected = before.get(user).find((address) => address !== '10.0.0.2');
      chai.expect(host, user).to.equal(expected);
    }
  }).timeout(10000);

  /**
   * a pod that did not answer is the last one for a while, then it is used again
   */
  it('should use a pod that did not answer only after the others', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    sinon.stub(dns.promises, 'lookup').resolves([ipv4('10.0.1.1'), ipv4('10.0.1.2')]);
    const [host, nextHost] = await AffinityUtils.getHosts('failed-pod', 'jane');

    // call: its pod did not answer
    AffinityUtils.setFailed(host);
    chai.expect(await AffinityUtils.getHosts('failed-pod', 'jane')).to.deep.equal([nextHost, host]);

    // case: none of them answered: the order of the user again
    AffinityUtils.setFailed(nextHost);
    chai.expect(await AffinityUtils.getHosts('failed-pod', 'jane')).to.deep.equal([host, nextHost]);

    // check: after a while its pod is used again
    clock.tick(AffinityUtils.Constants.FailedInterval);
    chai.expect(await AffinityUtils.getHosts('failed-pod', 'jane')).to.deep.equal([host, nextHost]);
  }).timeout(10000);

  /**
   * a host with one address, localhost, or an address: the host as it is, as without affinity
   */
  it('should keep a host with one address', async () => {
    const stubLookup = sinon
      .stub(dns.promises, 'lookup')
      .resolves([ipv4('10.0.0.1'), { address: 'fd00::1', family: 6 }]);

    // check: the two kinds of addresses of one pod are one pod
    chai.expect(await AffinityUtils.getHosts('one-pod', 'jane')).to.deep.equal(['one-pod']);

    // check: no lookup
    stubLookup.resetHistory();
    for (const host of ['localhost', '10.0.0.1', '::1']) {
      chai.expect(await AffinityUtils.getHosts(host, 'jane')).to.deep.equal([host]);
    }
    chai.expect(stubLookup.callCount).to.equal(0);

    // case: the lookup fails: the host as it is, the call then says what is wrong
    stubLookup.rejects(new Error('getaddrinfo ENOTFOUND'));
    chai.expect(await AffinityUtils.getHosts('unknown-pod', 'jane')).to.deep.equal(['unknown-pod']);
  }).timeout(10000);

  /**
   * the lookups under high usage: one for the calls that wait for it, then none until the addresses are too old; a
   * lookup that fails later keeps the known addresses
   */
  it('should look up the addresses once in a while', async () => {
    const clock = sinon.useFakeTimers({ toFake: ['performance'] });
    const stubLookup = sinon.stub(dns.promises, 'lookup').resolves([ipv4('10.0.0.1'), ipv4('10.0.0.2')]);

    // call: many at the same time, and again later
    await Promise.all(users.map((user) => AffinityUtils.getHosts('many-calls', user)));
    await AffinityUtils.getHosts('many-calls', 'jane');
    chai.expect(stubLookup.callCount).to.equal(1);

    // case: too old, and the lookup fails
    stubLookup.rejects(new Error('getaddrinfo EAI_AGAIN'));
    clock.tick(AffinityUtils.Constants.LookupInterval);
    chai.expect(await AffinityUtils.getHosts('many-calls', 'jane')).to.have.length(2);
    chai.expect(stubLookup.callCount).to.equal(2);
  }).timeout(10000);

  /**
   * an address in a url: an IPv6 one is in brackets
   */
  it('should write a host in a url', async () => {
    chai.expect(AffinityUtils.getUrlHost('classes')).to.equal('classes');
    chai.expect(AffinityUtils.getUrlHost('10.0.0.1')).to.equal('10.0.0.1');
    chai.expect(AffinityUtils.getUrlHost('fd00::1')).to.equal('[fd00::1]');
  }).timeout(10000);
});
