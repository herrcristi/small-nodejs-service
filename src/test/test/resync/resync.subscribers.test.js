const sinon = require('sinon');
const chai = require('chai');

const TestsUtils = require('../../tests.utils.js');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const SchoolsRest = require('../../../services/rest/schools.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');

/**
 * the resync of the services that keep references: it answers and ends its job
 * what is updated: resync.schools.test.js, resync.users.test.js, resync.classes.test.js, resync.locations.test.js,
 * resync.schedules.test.js, resync.schedules.lists.test.js, students.references.service.resync.test.js; users-auth is a
 * placeholder, that updates nothing
 */
describe('Resync Subscribers', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const names = ['users', 'users-auth', 'admins', 'students', 'professors', 'groups', 'schedules'];
  const getService = (name) => require(`../../../services/${name}/${name}.references.service.js`);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * some changed objects, or all the references: the job ends with 0 changed objects
   */
  it('should end the job without a change', async () => {
    // these ones do not keep the locations
    const someLocations = { referenceServiceName: 'locations', referenceIDs: ['room'] };
    for (const name of ['users', 'admins', 'students', 'professors', 'groups']) {
      const res = await TestsUtils.resync(getService(name), someLocations, _ctx);
      chai.expect(res, name).to.deep.equal({ state: 'success', count: 0, updatesCount: 0 });
    }

    // the placeholder
    for (const referencesInfo of [someLocations, {}]) {
      const res = await TestsUtils.resync(getService('users-auth'), referencesInfo, _ctx);
      chai.expect(res).to.deep.equal({ state: 'success', count: 0, updatesCount: 0 });
    }
  }).timeout(10000);

  /**
   * the answer has the job, which is updated in its own school (the one of who asked for the resync)
   */
  it('should answer with the job', async () => {
    for (const name of names) {
      // stub: an empty school
      const stubPut = sinon.stub(JobsRest, 'put').resolves({ status: 200, value: {} });
      sinon.stub(ClassesRest, 'enumAll').resolves({ status: 200, value: [] });
      sinon.stub(GroupsRest, 'enumAll').resolves({ status: 200, value: [] });
      sinon.stub(LocationsRest, 'enumAll').resolves({ status: 200, value: [] });
      sinon.stub(SchedulesRest, 'enumAll').resolves({ status: 200, value: [] });
      sinon.stub(UsersRest, 'enumAll').resolves({ status: 200, value: [] });
      sinon.stub(SchoolsRest, 'getAllByIDs').resolves({ status: 200, value: [{ id: 'school1' }] });
      sinon.stub(DbOpsUtils, 'updateManyReferences').resolves({ status: 200, value: 0 });
      sinon.stub(DbOpsUtils, 'enumAll').resolves({ status: 200, value: [] });
      const res = await getService(name).resync({ job: { id: 'J1', tenantID: 'portal' } }, _ctx);
      chai.expect(res, name).to.deep.equal({ status: 202, value: { id: 'J1' } });

      // the start, the steps of the work, then the end (the work can go on after the answer)
      await TestsUtils.waitUntil(async () => {
        const updates = stubPut.args.map(([id, { state }, ctx]) => [id, state, ctx.tenantID]);
        chai.expect(updates.at(0), name).to.deep.equal(['J1', 'started', 'portal']);
        chai.expect(updates.at(-1), name).to.deep.equal(['J1', 'success', 'portal']);
      });
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * not valid, without a school, or a job that has already ended: the job is not finished
   */
  it('should refuse the other calls', async () => {
    const job = { id: 'J1', tenantID: 'school1' };
    for (const name of names) {
      const service = getService(name);
      const stubPut = sinon.stub(JobsRest, 'put').resolves({ status: 409, error: { message: 'Ended' } });

      // not valid: without a job, the ids without their service
      chai.expect((await service.resync({}, _ctx)).status, name).to.equal(400);
      chai.expect((await service.resync({ job, referenceIDs: ['math'] }, _ctx)).status, name).to.equal(400);

      // without a school (the users and the logins are not in a school)
      if (!name.startsWith('users')) {
        chai.expect((await service.resync({ job }, { ..._ctx, tenantID: null })).status, name).to.equal(400);
      }
      chai.expect(stubPut.callCount, name).to.equal(0);

      // the job has ended
      chai.expect((await service.resync({ job }, _ctx)).status, name).to.equal(409);
      chai.expect(stubPut.callCount, name).to.equal(1);
      sinon.restore();
    }
  }).timeout(10000);
});
