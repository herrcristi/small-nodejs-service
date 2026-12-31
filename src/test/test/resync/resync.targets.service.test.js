const sinon = require('sinon');
const chai = require('chai');

const ConfigServices = require('../../../services/config.services.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const ResyncConstants = require('../../../services/resync/resync.constants.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * which services are called: from the references of the services (given at start), compared here with what the services
 * notify, so a new reference or a new subscription that would never be updated is found; then the call of a service
 */
describe('Resync Targets Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const services = ConfigServices.Constants.Modes.alllocal[0].services;
  const lockedTargetService = { id: 'school1_students', lockID: 'L1' };
  const jobCtx = { reqID: 'testReq', lang: 'en', tenantID: 'portal', userID: 'pa1' };
  const innerJob = { id: 'J2', jobID: 'job1', targetServiceName: 'students', _ctx: jobCtx };
  const referencesInfo = { referenceServiceName: 'classes', referenceIDs: ['math'] };
  const fail = { status: 500, error: { message: 'Failed' } };
  const done = { status: 200, value: 7 };

  /**
   * the subscriptions of the services: { classes: ['students', 'professors', 'schedules'], ... }
   */
  const getSubscriptions = async () => {
    const subscriptions = {};
    for (const service of services) {
      const rest = require(`../../../services/rest/${service.ServiceName}.rest.js`);
      if (!rest.subscribe) {
        continue;
      }
      const stub = sinon.stub(rest, 'subscribe').resolves({ status: 200, value: true });
      await service.initNotifications();
      // the cache has no name: it is in the process of the users
      const names = stub.args.map(([subscription]) => subscription.serviceName).filter((name) => name);
      if (names.length) {
        subscriptions[service.ServiceName] = names;
      }
      stub.restore();
    }
    return subscriptions;
  };

  /**
   * the services that a service references: { students: ['users', 'classes', 'groups', 'schedules'], ... }
   */
  const getReferences = () => {
    const references = {};
    for (const service of services) {
      references[service.ServiceName] = service.getReferences().map((ref) => ref.service.Constants.ServiceName);
    }
    return references;
  };

  before(async function () {});

  beforeEach(async function () {
    sinon.stub(StudentsRest, 'resync').resolves({ status: 202, value: { id: 'J2' } });
    sinon.stub(ResyncJobsService, 'get');
    sinon.stub(ResyncJobsService, 'end').resolves();
    sinon.stub(ResyncJobsService, 'waitForEnd').resolves(done);
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the services that have references, in the order of the services
   */
  it('should get the services with references', async () => {
    const names = ResyncTargetsService.getTargetServicesNames(_ctx);
    chai.expect(names).to.deep.equal(['users', 'admins', 'professors', 'students', 'groups', 'schedules']);

    const references = getReferences();
    const withReferences = Object.keys(references).filter((name) => references[name].length);
    chai.expect([...names].sort()).to.deep.equal(withReferences.sort());
  }).timeout(10000);

  /**
   * the Portal School: only the users and their logins (the other services have nothing there)
   */
  it('should call only the users and users-auth services in the Portal School', async () => {
    const portalCtx = { ..._ctx, tenantID: SchoolsRest.getPortalSchoolID() };
    chai.expect(ResyncTargetsService.getTargetServicesNames(portalCtx)).to.deep.equal(['users', 'users-auth']);

    // without a Portal School in the configuration no tenant is the Portal School
    sinon.stub(process, 'env').value({ ...process.env, SMALL_API_PORTAL_SCHOOL_ID: '' });
    chai.expect(SchoolsRest.isPortalTenant({ ..._ctx, tenantID: '' })).to.equal(false);
  }).timeout(10000);

  /**
   * every service that is notified of the changes of another one has a reference to it, so the resync updates it;
   * except users-auth (the logins of the removed users), and the services that only drop their collection of a deleted
   * school
   */
  it('should have every subscription of the services', async () => {
    const subscriptions = await getSubscriptions();
    const references = getReferences();
    for (const [serviceName, names] of Object.entries(subscriptions)) {
      let expected = names;
      if (serviceName === 'users') {
        expected = expected.filter((name) => name !== 'users-auth');
      }
      if (serviceName === 'schools') {
        expected = ['users'];
      }
      const referencedBy = Object.keys(references).filter((name) => references[name].includes(serviceName));
      chai.expect(referencedBy.sort(), serviceName).to.deep.equal([...expected].sort());
    }

    // each of them can be sent again what it did not get (the resync service itself finds the deleted schools)
    for (const [serviceName, names] of Object.entries(subscriptions)) {
      const targetServicesNames = names.filter((name) => name !== ResyncConstants.ServiceName);
      for (const name of targetServicesNames) {
        chai.expect(ResyncTargetsService.isTargetService(serviceName, name), `${serviceName} ${name}`).to.equal(true);
      }
    }

    // a service without a reference to the changed objects, and another name, are refused
    const others = { classes: ['jobs', 'users', 'users-auth'], users: ['classes', 'events'], students: ['students'] };
    for (const [serviceName, names] of Object.entries(others)) {
      for (const name of names) {
        chai.expect(ResyncTargetsService.isTargetService(serviceName, name), `${serviceName} ${name}`).to.equal(false);
      }
    }
    for (const name of ['unknown', 'resync', 'students-internal', 'http://localhost/', 'constructor', '__proto__']) {
      chai.expect(ResyncTargetsService.isTargetService('schools', name), name).to.equal(false);
    }
  }).timeout(10000);

  /**
   * the order: a service is called after the ones that it references; not checked for two services that reference each
   * other (the students and the groups)
   */
  it('should have the services in the order of their references', async () => {
    const names = ResyncTargetsService.getServicesNames();
    const references = getReferences();
    for (const [serviceName, referencedNames] of Object.entries(references)) {
      // example: the students reference the users, the classes, the groups and the schedules; the groups and the
      // schedules reference the students too, so only the users and the classes are checked
      const checkedNames = referencedNames.filter((name) => !references[name].includes(serviceName));
      for (const referencedName of checkedNames) {
        const isBefore = names.indexOf(referencedName) < names.indexOf(serviceName);
        chai.expect(isBefore, `${referencedName} before ${serviceName}`).to.equal(true);
      }
    }
  }).timeout(10000);

  /**
   * each inner job has a text
   */
  it('should have the texts of the inner jobs', async () => {
    const portalCtx = { ..._ctx, tenantID: SchoolsRest.getPortalSchoolID() };
    const names = [
      'notifications',
      ...ResyncTargetsService.getTargetServicesNames(_ctx),
      ...ResyncTargetsService.getTargetServicesNames(portalCtx),
    ];
    for (const lang of ['en', 'ro']) {
      const strings = require(`../../../translations/${lang}.json`);
      for (const name of names) {
        chai.expect(strings[`jobs.resync.${name}`], `${lang} ${name}`).to.be.a('string');
      }
      for (const id of Object.values(ResyncConstants.JobMessages)) {
        chai.expect(strings[id], `${lang} ${id}`).to.be.a('string');
      }
    }
  }).timeout(10000);

  /**
   * the service is called once, with its inner job and the school of the job; then the end of its work is waited
   */
  it('should call a service and wait for its work', async () => {
    const res = await ResyncTargetsService.resyncTargetService(lockedTargetService, innerJob, referencesInfo, _ctx);
    chai.expect(res).to.deep.equal(done);
    const resyncInfo = { job: { id: 'J2', tenantID: 'portal' }, ...referencesInfo };
    chai.expect(StudentsRest.resync.args).to.deep.equal([[resyncInfo, _ctx]]);
    chai.expect(ResyncJobsService.waitForEnd.args).to.deep.equal([[lockedTargetService, innerJob, _ctx]]);
    chai.expect(ResyncJobsService.get.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the answer of the call is lost (a timeout, or it throws): the job tells if the work has started
   */
  it('should wait for a work whose call failed but has started', async () => {
    ResyncJobsService.get.resolves({ status: 200, value: { state: 'started' } });
    for (const call of [async () => fail, async () => Promise.reject(new Error('Stopped'))]) {
      StudentsRest.resync.callsFake(call);
      const res = await ResyncTargetsService.resyncTargetService(lockedTargetService, innerJob, referencesInfo, _ctx);
      chai.expect(res).to.deep.equal(done);
    }
    chai.expect(ResyncJobsService.end.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the call failed and the work has not started, or nobody knows: its job is failed, so a call that arrives later does
   * nothing
   */
  it('should end the job of a call that failed', async () => {
    StudentsRest.resync.resolves(fail);
    ResyncJobsService.get.onFirstCall().resolves({ status: 200, value: { state: 'notstarted' } });
    ResyncJobsService.get.onSecondCall().resolves(fail);
    for (let i = 0; i < 2; i++) {
      const res = await ResyncTargetsService.resyncTargetService(lockedTargetService, innerJob, referencesInfo, _ctx);
      chai.expect(res).to.deep.equal(fail);
    }
    const failed = [innerJob, 'failed'];
    chai.expect(ResyncJobsService.end.args).to.deep.equal([failed, failed]);
    chai.expect(ResyncJobsService.waitForEnd.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the services with a collection for each school are notified again only of the deleted ones; nothing is dropped when
   * the schools can not be read
   */
  it('should notify again only the deleted schools', async () => {
    const stubRead = sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [{ id: 'A' }] });
    const stubNotify = sinon.stub(JobsRest, 'notification').resolves({ status: 200, value: true });
    const notify = async (ids) => await ResyncTargetsService.notifyDeletedSchools('jobs', ids, _ctx);

    chai.expect(await notify(['A', 'B'])).to.deep.equal({ status: 200, value: 1 });
    chai.expect(stubNotify.args).to.deep.equal([[{ serviceName: 'schools', removed: [{ id: 'B' }] }, _ctx]]);
    chai.expect(stubRead.firstCall.args[3]).to.deep.equal({ readPreference: 'primary' });

    stubNotify.resetHistory();
    chai.expect(await notify(['A'])).to.deep.equal({ status: 200, value: 0 });
    stubRead.resolves(fail);
    chai.expect(await notify(['B'])).to.deep.equal(fail);
    chai.expect(stubNotify.callCount).to.equal(0);

    stubRead.resolves({ status: 200, value: [] });
    stubNotify.resolves(fail);
    chai.expect(await notify(['B'])).to.deep.equal(fail);
    stubNotify.rejects(new Error('Failed'));
    chai.expect((await notify(['B'])).status).to.equal(500);
  }).timeout(10000);
});
