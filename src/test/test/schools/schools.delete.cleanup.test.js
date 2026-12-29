const sinon = require('sinon');
const chai = require('chai');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');

/**
 * the services with a collection for each school: when a school is deleted, each one drops the collection of the school
 * (the schools notification removed)
 */
const TenantServices = [
  'admins',
  'students',
  'professors',
  'classes',
  'locations',
  'groups',
  'schedules',
  'events',
  'jobs',
  'resync',
].map((name) => ({
  name,
  collections: name === 'jobs' ? ['jobs', 'jobs-inner'] : [name], // the inner jobs have their own collection
  Database: require(`../../../services/${name}/${name}.database.js`),
  ReferencesService: require(`../../../services/${name}/${name}.references.service.js`),
}));

describe('Schools delete cleanup', function () {
  // the request of a portal admin (the portal school), which deletes the schools
  const _ctx = {
    reqID: 'testReq',
    lang: 'en',
    tenantID: 'portal-school',
    userID: 'pa1',
    username: 'pa@testdomain.test',
  };
  const fail = { status: 500, error: { message: 'Test error message', error: new Error('Test error') } };

  // the resync also removes its record of the school (its next times)
  const stubResync = () =>
    sinon.stub(ResyncSchoolsService, 'deleteSchoolResync').resolves({ status: 200, value: true });

  afterEach(async function () {
    sinon.restore();
  });

  /**
   * the collection of a tenant: <service>_<school id> (the jobs have two of them); a tenant is required
   */
  it('should drop the collection of a tenant', async () => {
    for (const { name, collections, Database } of TenantServices) {
      const stubDrop = sinon.stub(DBMgr, 'dropCollection').resolves({ status: 200, value: true });

      // call
      const res = await Database.drop({ ..._ctx, tenantID: 'school1' });

      // check: the collection of the school
      chai.expect(res, name).to.deep.equal({ status: 200, value: true });
      const dropped = stubDrop.args.map(([, collectionName]) => collectionName);
      chai.expect(dropped, name).to.deep.equal(collections.map((collection) => `${collection}_school1`));

      // case: no tenant
      const resNone = await Database.drop({ ..._ctx, tenantID: undefined });
      chai.expect(resNone.status, name).to.equal(400);
      chai.expect(stubDrop.callCount, name).to.equal(collections.length);
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * a school deleted: each service drops the collection of the school; a modified school changes nothing
   */
  it('should drop the collections of the deleted schools', async () => {
    for (const { name, Database, ReferencesService } of TenantServices) {
      stubResync();
      const stubDrop = sinon.stub(Database, 'drop').resolves({ status: 200, value: true });

      // call: school1 and school2 deleted, school3 changed
      const notification = {
        serviceName: 'schools',
        removed: [{ id: 'school1' }, { id: 'school2' }],
        modified: [{ id: 'school3', name: 'North High School' }],
      };
      const res = await ReferencesService.notification(notification, _ctx);

      // check: the collections of the deleted schools, in their tenant
      chai.expect(res, name).to.deep.equal({ status: 200, value: true });
      chai
        .expect(
          stubDrop.args.map(([ctx]) => ctx.tenantID),
          name
        )
        .to.deep.equal(['school1', 'school2']);

      // case: only a modified school, or schools already dropped: nothing dropped
      stubDrop.resetHistory();
      const resModified = await ReferencesService.notification(
        { serviceName: 'schools', modified: notification.modified },
        _ctx
      );
      chai.expect(resModified, name).to.deep.equal({ status: 200, value: false });
      chai.expect(stubDrop.callCount, name).to.equal(0);
      stubDrop.resolves({ status: 200, value: false });
      const resDropped = await ReferencesService.notification(
        { serviceName: 'schools', removed: notification.removed },
        _ctx
      );
      chai.expect(resDropped, name).to.deep.equal({ status: 200, value: false });
      sinon.restore();
    }
  }).timeout(10000);

  /**
   * a collection can not be dropped: the next schools are still done, the first failure is returned at the end
   */
  it('should drop the next schools after a failure', async () => {
    for (const { name, Database, ReferencesService } of TenantServices) {
      stubResync();
      const stubDrop = sinon.stub(Database, 'drop');
      stubDrop.onFirstCall().resolves(fail);
      stubDrop.onSecondCall().resolves({ status: 200, value: true });

      // call
      const notification = { serviceName: 'schools', removed: [{ id: 'school1' }, { id: 'school2' }] };
      const res = await ReferencesService.notification(notification, _ctx);

      // check: both tried, the failure
      chai.expect(stubDrop.callCount, name).to.equal(2);
      chai.expect(res, name).to.deep.equal(fail);
      sinon.restore();
    }
  }).timeout(10000);
});
