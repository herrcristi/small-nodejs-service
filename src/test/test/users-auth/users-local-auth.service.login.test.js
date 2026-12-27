const sinon = require('sinon');
const chai = require('chai');

const CommonUtils = require('../../../core/utils/common.utils.js');
const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const UsersAuthConstants = require('../../../services/users-auth/users-auth.constants.js');
const UsersAuthDatabase = require('../../../services/users-auth/users-local-auth.database.js');
const UsersLocalAuthService = require('../../../services/users-auth/users-local-auth.service.js');

/**
 * the login of the local provider: its time and answer do not tell if an account exists
 */
describe('Users Local Auth Service login', function () {
  const _ctx = { reqID: 'testReq', lang: 'en' };
  const config = { serviceName: UsersAuthConstants.ServiceName };
  const objInfo = { username: 'user@testdomain.test', password: 'Password1!' };

  before(async function () {});

  beforeEach(function () {
    sinon.stub(UsersAuthDatabase, 'collection').resolves(null);
  });

  afterEach(function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * an unknown account takes the time of a wrong password (the hash is computed anyway)
   */
  it('should hash the password also for an account that does not exist', async () => {
    // stub: no account; count the hashes
    sinon.stub(DbOpsUtils, 'getOne').returns({ status: 404, error: { message: 'Not found' } });
    const spyHash = sinon.spy(CommonUtils, 'getHash');

    // call
    const res = await UsersLocalAuthService.login(config, objInfo, _ctx);

    // check: not found, after the same hashes as a wrong password
    chai.expect(res.status).to.equal(404);
    chai.expect(spyHash.callCount).to.equal(2); // the same work as a wrong password: the password and the site salt
  });

  /**
   * a wrong password is refused, whatever the length of the stored hash
   */
  it('should refuse a wrong password, also when the stored hash has another length', async () => {
    // stub: the stored account changes in the loop
    const getOne = sinon.stub(DbOpsUtils, 'getOne');

    // a stored hash of the same length and a shorter one: both 401
    for (const password of ['0'.repeat(128), 'short']) {
      getOne.returns({ status: 200, value: { id: objInfo.username, salt: 'salt1', password } });
      const res = await UsersLocalAuthService.login(config, objInfo, _ctx);
      chai.expect(res.status).to.equal(401);
      chai.expect(res.error.message).to.equal('Invalid username/password');
    }
  });

  /**
   * the right password logs in; the account is not changed (the session has its own record)
   */
  it('should accept the right password', async () => {
    // the stored hash of the right password, as post computes it; no write is expected
    const salt = 'salt1';
    const userHash = await CommonUtils.getHash(objInfo.password, salt);
    const stored = await CommonUtils.getHash(userHash, process.env.SMALL_API_SALT);
    sinon.stub(DbOpsUtils, 'getOne').returns({ status: 200, value: { id: objInfo.username, salt, password: stored } });
    const stubPut = sinon.stub(DbOpsUtils, 'put');

    // call
    const res = await UsersLocalAuthService.login(config, objInfo, _ctx);

    // check: logged in, without the password and the salt, nothing written
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value.id).to.equal(objInfo.username);
    chai.expect(res.value).to.not.have.any.keys('password', 'salt');
    chai.expect(stubPut.callCount).to.equal(0);
  });

  /**
   * many logins at once: only some passwords are hashed at the same time, the next ones wait, and all are answered
   */
  it('should hash only some passwords at the same time', async () => {
    const { MaxRunning } = UsersAuthConstants.PasswordHashLimits;

    // stub: count the hashes that run at the same time
    sinon.stub(DbOpsUtils, 'getOne').returns({ status: 404, error: { message: 'Not found' } });
    let running = 0;
    let maxRunning = 0;
    const stubHash = sinon.stub(CommonUtils, 'getHash').callsFake(async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await CommonUtils.sleep(1);
      running -= 1;
      return 'hash';
    });

    // call
    const logins = Array.from({ length: 10 }, () => UsersLocalAuthService.login({ ...config }, objInfo, _ctx));
    const res = await Promise.all(logins);

    // check: two hashes for each login
    chai.expect(res.map((r) => r.status)).to.deep.equal(new Array(10).fill(404));
    chai.expect(stubHash.callCount).to.equal(20);
    chai.expect(maxRunning).to.equal(MaxRunning);
  });

  /**
   * the account is read when the turn of the login comes: an old password does not log in when it was changed while the
   * login waited
   */
  it('should check the password that the account has when the turn of the login comes', async () => {
    const { MaxRunning } = UsersAuthConstants.PasswordHashLimits;

    // stub: the stored hash is the one of the password, until it is changed
    sinon.stub(CommonUtils, 'getHash').callsFake(async (string) => {
      await CommonUtils.sleep(5);
      return `hash ${string}`;
    });
    let password = `hash hash ${objInfo.password}`;
    sinon.stub(DbOpsUtils, 'getOne').callsFake(async () => {
      return { status: 200, value: { id: objInfo.username, salt: 'salt1', password } };
    });

    // call: the first logins run, the last one waits; the password is changed meanwhile
    const logins = Array.from({ length: MaxRunning + 1 }, () =>
      UsersLocalAuthService.login({ ...config }, objInfo, _ctx)
    );
    await CommonUtils.sleep(1);
    password = 'hash hash NewPassword1!';
    const res = await Promise.all(logins);

    // check
    chai.expect(res.map((r) => r.status)).to.deep.equal([...new Array(MaxRunning).fill(200), 401]);
  });

  /**
   * too many logins wait: the next one is refused after a second (503), its account is not read and nothing is hashed for
   * it; the ones that wait are all checked
   */
  it('should refuse a login when too many wait already', async () => {
    const { MaxRunning, MaxWait, TurnTime, RefuseDelay } = UsersAuthConstants.PasswordHashLimits;
    const maxWaiting = (MaxWait / TurnTime) * MaxRunning;
    chai.expect(maxWaiting).to.equal(600);

    // stub: no account, the hashes take no time
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne').returns({ status: 404, error: { message: 'Not found' } });
    sinon.stub(CommonUtils, 'getHash').resolves('hash');
    const stubSleep = sinon.stub(CommonUtils, 'sleep').resolves();

    // call: as many as can run and wait, and one more
    const logins = Array.from({ length: MaxRunning + maxWaiting + 1 }, () =>
      UsersLocalAuthService.login({ ...config }, objInfo, _ctx)
    );
    const res = await Promise.all(logins);

    // check
    const refused = res.pop();
    chai.expect(refused.status).to.equal(503);
    chai.expect(stubSleep.args).to.deep.equal([[RefuseDelay]]);
    chai.expect(res.every((r) => r.status === 404)).to.equal(true);
    chai.expect(stubGetOne.callCount).to.equal(MaxRunning + maxWaiting);
  });

  /**
   * a new password (an invite, a reset, a change) does not wait for the logins that came before it; a login has its turn
   * after some new passwords (Turns)
   */
  it('should hash a new password before the logins that wait', async () => {
    const { MaxRunning, Turns } = UsersAuthConstants.PasswordHashLimits;
    chai.expect(Turns).to.deep.equal({ high: 3, medium: 1 });

    // stub: no account for the logins; the passwords in the order in which they are hashed
    sinon.stub(DbOpsUtils, 'getOne').returns({ status: 404, error: { message: 'Not found' } });
    sinon.stub(DbOpsUtils, 'put').returns({ status: 200, value: { id: objInfo.username } });
    const hashed = [];
    sinon.stub(CommonUtils, 'getHash').callsFake(async (string, salt) => {
      if (salt !== process.env.SMALL_API_SALT) {
        hashed.push(string);
      }
      await CommonUtils.sleep(1);
      return 'hash';
    });

    // call: the first logins run and two wait, then five new passwords come
    const calls = Array.from({ length: MaxRunning + 2 }, () =>
      UsersLocalAuthService.login({ ...config }, { ...objInfo, password: 'login' }, _ctx)
    );
    await CommonUtils.sleep(0);
    for (const password of ['new 1', 'new 2', 'new 3', 'new 4', 'new 5']) {
      calls.push(UsersLocalAuthService.putResetPassword({ ...config }, objInfo.username, { password }, _ctx));
    }
    await Promise.all(calls);

    // check
    const waited = hashed.slice(MaxRunning);
    chai.expect(waited).to.deep.equal(['new 1', 'new 2', 'new 3', 'login', 'new 4', 'new 5', 'login']);
  });

  /**
   * a login that waited too long is not checked (503); a new password is always hashed: its emailed link is used already
   */
  it('should not check a login that waited too long, but hash a new password', async () => {
    const { MaxWait } = UsersAuthConstants.PasswordHashLimits;

    // stub: every turn comes too late
    sinon.stub(CommonUtils, 'getDuration').returns(MaxWait + 1);
    const stubGetOne = sinon.stub(DbOpsUtils, 'getOne');
    const stubPut = sinon.stub(DbOpsUtils, 'put').returns({ status: 200, value: { id: objInfo.username } });
    const spyHash = sinon.spy(CommonUtils, 'getHash');

    // call: the login, the same for an account that exists or not (it is not read)
    const rLogin = await UsersLocalAuthService.login({ ...config }, objInfo, _ctx);
    chai.expect(rLogin.status).to.equal(503);
    chai.expect(stubGetOne.callCount).to.equal(0);
    chai.expect(spyHash.callCount).to.equal(0);

    // call: the new password of an emailed link
    const newPassword = { password: 'NewPassword1!' };
    const rPut = await UsersLocalAuthService.putResetPassword({ ...config }, objInfo.username, newPassword, _ctx);
    chai.expect(rPut.status).to.equal(200);
    chai.expect(spyHash.callCount).to.equal(2);
    const put = stubPut.args[0][2];
    chai.expect(put).to.have.all.keys('salt', 'password');
    chai.expect(put.password).to.match(/^[0-9a-f]{128}$/);
  });
});
