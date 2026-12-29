/**
 * Affinity utils: the calls of a user go to the same pod of a process, so what the pod keeps in its memory for the user
 * is used again
 *
 * a host name that has several addresses (a headless Service of Kubernetes, a scaled service of docker compose) is a
 * process with several pods; the pod of a key is chosen by a hash of the key and of each address (rendezvous hashing):
 * every caller chooses the same one without asking the others, and when a pod is added or stops only its own keys move
 */
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');

const Constants = {
  // how long the addresses of a host are used before they are looked up again, in ms
  LookupInterval: 5 * 1000,

  // how long an address that did not answer is used only when the others do not answer either, in ms
  FailedInterval: 10 * 1000,
};

const Private = {
  // the addresses of each host: { accounts: { addresses: ['10.0.0.1', '10.0.0.2'], time } }
  Hosts: new Map(),

  // the lookups that did not end yet: { accounts: promise }, one for each host
  Lookups: new Map(),

  // the addresses that did not answer: { '10.0.0.1': time }
  Failed: new Map(),

  /**
   * the addresses of a host now; a pod with two kinds of addresses is counted once: only the IPv4 ones when there are any
   * example: 'accounts' -> ['10.0.0.1', '10.0.0.2']
   * a lookup that fails gives the last known ones (none: an empty list)
   */
  lookup: async (host) => {
    try {
      const found = await dns.promises.lookup(host, { all: true });
      const family = found.some((item) => item.family === 4) ? 4 : 6;
      const addresses = found.filter((item) => item.family === family).map((item) => item.address);
      return [...new Set(addresses)];
    } catch (e) {
      console.log(`\nAffinity: failed to look up ${host}: ${e.message}`);
      return Private.Hosts.get(host)?.addresses || [];
    }
  },

  /**
   * the addresses of a host, looked up again after a while (LookupInterval): one lookup for all the calls that wait
   */
  getAddresses: async (host) => {
    const known = Private.Hosts.get(host);
    if (known && performance.now() - known.time < Constants.LookupInterval) {
      return known.addresses;
    }

    let lookup = Private.Lookups.get(host);
    if (!lookup) {
      lookup = Private.lookup(host);
      Private.Lookups.set(host, lookup);
    }

    const addresses = await lookup;
    Private.Lookups.delete(host);
    Private.Hosts.set(host, { addresses, time: performance.now() });
    return addresses;
  },

  /**
   * the weight of an address for a key: the address with the largest one is the pod of the key
   */
  getWeight: (key, address) => {
    return crypto.createHash('sha256').update(`${key}|${address}`).digest('hex');
  },

  /**
   * if an address did not answer a short time ago (setFailed)
   */
  isFailed: (address) => {
    const time = Private.Failed.get(address);
    if (time === undefined) {
      return false;
    }
    if (performance.now() - time < Constants.FailedInterval) {
      return true;
    }

    Private.Failed.delete(address);

    return false;
  },
};

const Public = {
  Constants,

  /**
   * the hosts to call for a key, in order: the pod of the key, then the ones that replace it when it does not answer
   * host: a name ('accounts'); key: what the calls have in common (the id of a user); without a key: any order
   * example: 'accounts' with two pods, the key 'jane' -> ['10.0.0.2', '10.0.0.1']; the key 'john' -> ['10.0.0.1', ...]
   * a host with one address is returned as it is (['accounts']), and so are localhost and an address
   */
  getHosts: async (host, key) => {
    if (host === 'localhost' || net.isIP(host)) {
      return [host];
    }

    const addresses = await Private.getAddresses(host);
    if (addresses.length < 2) {
      return [host];
    }

    // by their weight for the key, the largest first
    const usedKey = key || crypto.randomUUID();
    const weights = new Map(addresses.map((address) => [address, Private.getWeight(usedKey, address)]));
    const sorted = [...addresses].sort((a, b) => (weights.get(a) < weights.get(b) ? 1 : -1));

    // the ones that did not answer a short time ago are the last ones
    const failed = sorted.filter(Private.isFailed);
    const others = sorted.filter((address) => !failed.includes(address));
    return [...others, ...failed];
  },

  /**
   * a host of getHosts that did not answer: the next calls go to the other ones for a while (FailedInterval)
   */
  setFailed: (host) => {
    Private.Failed.set(host, performance.now());
  },

  /**
   * a host as it is written in a url: '10.0.0.1' -> '10.0.0.1', 'fd00::1' -> '[fd00::1]'
   */
  getUrlHost: (host) => {
    return net.isIPv6(host) ? `[${host}]` : host;
  },
};

module.exports = { ...Public };
