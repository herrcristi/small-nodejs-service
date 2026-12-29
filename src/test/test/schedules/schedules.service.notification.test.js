const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');

const SchedulesReferencesService = require('../../../services/schedules/schedules.references.service.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');

describe('Schedules Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Schedules', tenantID: 'school1' };
  const fail = { status: 500, error: { message: 'Database failure' } };

  before(async function () {});

  beforeEach(async function () {
    // the notifications of the schedules
    sinon.stub(SchedulesRest, 'raiseNotification');
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * classes notification: where a modified class is referenced it is updated, a deleted class stays in its schedules,
   * marked deleted; the schedules that changed are notified (the students, professors and groups keep the class of their
   * schedules)
   */
  it('should follow the classes of the schedules and notify the changed schedules', async () => {
    // stub: schedule1 references an older class1, schedule2 references class2
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences').callsFake(async (config, ref, obj) => ({
      status: 200,
      value: 1,
      ids: [obj.id === 'class1' ? 'schedule1' : 'schedule2'],
    }));
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences');
    const schedules = [{ id: 'schedule1' }, { id: 'schedule2' }];
    const stubRead = sinon.stub(DbOpsUtils, 'getAllByIDs').resolves({ status: 200, value: schedules });

    // call
    const mathematics = { id: 'class1', name: 'Mathematics', type: 'class', modifiedCount: 3, extra: 1 };
    const physics = { id: 'class2', name: 'Physics', type: 'class', status: 'active', modifiedCount: 5, extra: 1 };
    const notification = { serviceName: 'classes', modified: [mathematics], removed: [physics] };
    const res = await SchedulesReferencesService.notification(notification, _ctx);

    // check: the referenced class (only its fields)
    chai.expect(stubUpdateReferences.firstCall.args[1].fieldName).to.equal('class');
    chai.expect(stubUpdateReferences.firstCall.args[2]).to.deep.equal({
      id: 'class1',
      name: 'Mathematics',
      type: 'class',
      modifiedCount: 3,
    });

    // check: the deleted class is kept, marked deleted, one change newer than its last version; nothing is removed
    chai.expect(stubUpdateReferences.secondCall.args[1].fieldName).to.equal('class');
    chai.expect(stubUpdateReferences.secondCall.args[2]).to.deep.equal({
      id: 'class2',
      name: 'Physics',
      type: 'class',
      status: 'deleted',
      modifiedCount: 6,
    });
    chai.expect(stubRemove.callCount).to.equal(0);

    // check: the changed schedules are notified
    chai.expect(res).to.deep.equal({ status: 200, value: ['schedule1', 'schedule2'] });
    chai.expect(stubRead.firstCall.args[1]).to.deep.equal(['schedule1', 'schedule2']);
    chai.expect(SchedulesRest.raiseNotification.firstCall.args[0]).to.equal('modified');

    // check: the read asks the primary (inside the request that wrote the class, after the updates of the schedules)
    chai.expect(stubRead.firstCall.args[4]).to.deep.equal({ readPreference: DbOpsUtils.Constants.ReadPrimary });

    // case: only a modified class
    const resModified = await SchedulesReferencesService.notification(
      { serviceName: 'classes', modified: [mathematics] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: ['schedule1'] });

    // case: only a deleted class, that no schedule has: nothing is notified
    stubUpdateReferences.resolves({ status: 200, value: 0, ids: [] });
    SchedulesRest.raiseNotification.resetHistory();
    const resRemoved = await SchedulesReferencesService.notification(
      { serviceName: 'classes', removed: [physics] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: [] });
    chai.expect(SchedulesRest.raiseNotification.callCount).to.equal(0);

    // case: the changed schedules can not be read
    stubUpdateReferences.resolves({ status: 200, value: 1, ids: ['schedule1'] });
    stubRead.resolves(fail);
    chai.expect(await SchedulesReferencesService.notification(notification, _ctx)).to.deep.equal(fail);

    // case: the deleted class can not be marked
    stubRead.resolves({ status: 200, value: schedules });
    stubUpdateReferences.callsFake(async (config, ref, obj) =>
      obj.id === 'class2' ? fail : { status: 200, value: 1, ids: ['schedule1'] }
    );
    chai.expect(await SchedulesReferencesService.notification(notification, _ctx)).to.deep.equal(fail);

    // case: the modified class can not be updated
    stubUpdateReferences.resolves(fail);
    chai.expect(await SchedulesReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a failure does not stop the classes notification: the next classes and the deleted classes are still done, the
   * changed schedules are still notified, and the first failure is returned at the end
   */
  it('should do the next classes after a failure of the classes notification', async () => {
    // stub: the referenced class1 can not be updated; schedule2 references an older class2, schedule3 class3
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences');
    stubUpdateReferences.onFirstCall().resolves(fail);
    stubUpdateReferences.onSecondCall().resolves({ status: 200, value: 1, ids: ['schedule2'] });
    stubUpdateReferences.onThirdCall().resolves({ status: 200, value: 1, ids: ['schedule3'] });
    const stubRead = sinon
      .stub(DbOpsUtils, 'getAllByIDs')
      .resolves({ status: 200, value: [{ id: 'schedule2' }, { id: 'schedule3' }] });

    // call: class1 and class2 changed, class3 was deleted
    const mathematics = { id: 'class1', name: 'Mathematics', type: 'class', modifiedCount: 3 };
    const physics = { id: 'class2', name: 'Physics', type: 'class', modifiedCount: 2 };
    const chemistry = { id: 'class3', name: 'Chemistry', type: 'class' };
    const notification = { serviceName: 'classes', modified: [mathematics, physics], removed: [chemistry] };
    const res = await SchedulesReferencesService.notification(notification, _ctx);

    // check: the first failure is returned
    chai.expect(res).to.deep.equal(fail);

    // check: class2 and class3 are still done (class3 marked deleted), the changed schedules are notified
    chai.expect(stubUpdateReferences.secondCall.args[2].id).to.equal('class2');
    chai.expect(stubUpdateReferences.thirdCall.args[2]).to.deep.equal({
      id: 'class3',
      name: 'Chemistry',
      type: 'class',
      status: 'deleted',
    });
    chai.expect(stubRead.firstCall.args[1]).to.deep.equal(['schedule2', 'schedule3']);
  }).timeout(10000);

  /**
   * locations notification: where a modified location is referenced it is updated, a deleted location stays in the times
   * that have it, marked deleted; nothing is notified (nobody keeps the locations of the schedules)
   */
  it('should follow the locations of the schedules and keep a deleted location marked deleted', async () => {
    // stub: schedule1 references an older location1, schedule2 references location2
    const stubUpdateReferences = sinon.stub(DbOpsUtils, 'updateManyReferences').callsFake(async (config, ref, obj) => ({
      status: 200,
      value: 1,
      ids: [obj.id === 'location1' ? 'schedule1' : 'schedule2'],
    }));
    const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences');

    // call
    const hall = { id: 'location1', name: 'Hall', status: 'active', modifiedCount: 2, extra: 1 };
    const laboratory = { id: 'location2', name: 'Laboratory', status: 'active', modifiedCount: 4 };
    const notification = { serviceName: 'locations', modified: [hall], removed: [laboratory] };
    const res = await SchedulesReferencesService.notification(notification, _ctx);

    // check: the referenced location (only its fields), the deleted location kept, marked deleted, one change newer
    chai.expect(res).to.deep.equal({ status: 200, value: ['schedule1', 'schedule2'] });
    chai.expect(stubUpdateReferences.firstCall.args[1].fieldName).to.equal('schedules[].location');
    chai.expect(stubUpdateReferences.firstCall.args[2]).to.deep.equal({
      id: 'location1',
      name: 'Hall',
      status: 'active',
      modifiedCount: 2,
    });
    chai.expect(stubUpdateReferences.secondCall.args[1].fieldName).to.equal('schedules[].location');
    chai.expect(stubUpdateReferences.secondCall.args[2]).to.deep.equal({
      id: 'location2',
      name: 'Laboratory',
      status: 'deleted',
      modifiedCount: 5,
    });

    // check: nothing is removed or notified
    chai.expect(stubRemove.callCount).to.equal(0);
    chai.expect(SchedulesRest.raiseNotification.callCount).to.equal(0);

    // case: only one kind of change
    const resModified = await SchedulesReferencesService.notification(
      { serviceName: 'locations', modified: [hall] },
      _ctx
    );
    chai.expect(resModified).to.deep.equal({ status: 200, value: ['schedule1'] });
    const resRemoved = await SchedulesReferencesService.notification(
      { serviceName: 'locations', removed: [laboratory] },
      _ctx
    );
    chai.expect(resRemoved).to.deep.equal({ status: 200, value: ['schedule2'] });

    // case: the modified location can not be updated: the deleted location is still marked, the failure is returned
    stubUpdateReferences.callsFake(async (config, ref, obj) =>
      obj.id === 'location1' ? fail : { status: 200, value: 1, ids: ['schedule2'] }
    );
    chai.expect(await SchedulesReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
    chai.expect(stubUpdateReferences.lastCall.args[2].id).to.equal('location2');

    // case: the deleted location can not be marked
    stubUpdateReferences.callsFake(async (config, ref, obj) =>
      obj.id === 'location2' ? fail : { status: 200, value: 1, ids: ['schedule1'] }
    );
    chai.expect(await SchedulesReferencesService.notification(notification, _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * professors, groups and students notifications: where a modified one is referenced it is updated, a deleted one is
   * removed from the schedules; nothing is notified (nobody keeps them from the schedules)
   */
  it('should follow the professors, groups and students of the schedules', async () => {
    const sources = {
      professors: 'professors[]',
      groups: 'groups[]',
      students: 'students[]',
    };

    for (const serviceName in sources) {
      // stub
      const stubUpdateReferences = sinon
        .stub(DbOpsUtils, 'updateManyReferences')
        .resolves({ status: 200, value: 1, ids: ['schedule1'] });
      const stubRemove = sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves({ status: 200, value: 1 });

      // call
      const modified = { id: `${serviceName}1`, name: 'Modified', modifiedCount: 2, extra: 1 };
      const removed = { id: `${serviceName}2`, name: 'Removed' };
      const notification = { serviceName, modified: [modified], removed: [removed] };
      const res = await SchedulesReferencesService.notification(notification, _ctx);

      // check: the referenced object (only its fields), the removed one; nothing notified
      chai.expect(res, serviceName).to.deep.equal({ status: 200, value: ['schedule1'] });
      chai.expect(stubUpdateReferences.firstCall.args[1].fieldName, serviceName).to.equal(sources[serviceName]);
      chai.expect(stubUpdateReferences.firstCall.args[2], serviceName).to.not.have.property('extra');
      chai.expect(stubRemove.firstCall.args[2].id, serviceName).to.equal(`${serviceName}2`);
      chai.expect(SchedulesRest.raiseNotification.callCount, serviceName).to.equal(0);

      // case: only one kind of change
      const resRemoved = await SchedulesReferencesService.notification({ serviceName, removed: [removed] }, _ctx);
      chai.expect(resRemoved, serviceName).to.deep.equal({ status: 200, value: [] });
      const resModified = await SchedulesReferencesService.notification({ serviceName, modified: [modified] }, _ctx);
      chai.expect(resModified, serviceName).to.deep.equal({ status: 200, value: ['schedule1'] });

      // case: failures
      stubRemove.resolves(fail);
      chai.expect(await SchedulesReferencesService.notification(notification, _ctx), serviceName).to.deep.equal(fail);
      stubUpdateReferences.resolves(fail);
      chai.expect(await SchedulesReferencesService.notification(notification, _ctx), serviceName).to.deep.equal(fail);

      stubUpdateReferences.restore();
      stubRemove.restore();
    }
  }).timeout(10000);

  /**
   * professors and students notifications of a trace linked to the user invited again (previousID): its references take
   * its new id first, then the referenced object is updated
   */
  it('should follow the new id of a linked professor or student in the schedules', async () => {
    const sources = { professors: 'professors[]', students: 'students[]' };

    for (const serviceName in sources) {
      // stub: schedule1 references the previous id
      const stubID = sinon
        .stub(DbOpsUtils, 'updateManyReferencesID')
        .resolves({ status: 200, value: 1, ids: ['schedule1'] });
      const stubUpdateReferences = sinon
        .stub(DbOpsUtils, 'updateManyReferences')
        .resolves({ status: 200, value: 1, ids: ['schedule1'] });

      // call
      const linked = { id: 'user1', name: 'Jane Smith', modifiedCount: 3, previousID: 'old1' };
      const notification = { serviceName, modified: [linked] };
      const res = await SchedulesReferencesService.notification(notification, _ctx);

      // check: the new id first, then the referenced object
      chai.expect(res, serviceName).to.deep.equal({ status: 200, value: ['schedule1'] });
      chai.expect(stubID.firstCall.args[1].fieldName, serviceName).to.equal(sources[serviceName]);
      chai.expect(stubID.firstCall.args.slice(2, 4), serviceName).to.deep.equal(['old1', 'user1']);
      chai.expect(stubID.calledBefore(stubUpdateReferences), serviceName).to.equal(true);

      // case: the new id can not be written
      stubID.resolves(fail);
      chai.expect(await SchedulesReferencesService.notification(notification, _ctx), serviceName).to.deep.equal(fail);

      stubID.restore();
      stubUpdateReferences.restore();
    }
  }).timeout(10000);

  /**
   * no school: refused
   */
  it('should notification failed tenant', async () => {
    // call: each source, without a school
    for (const serviceName of ['classes', 'locations', 'professors', 'groups', 'students']) {
      const notification = { serviceName, modified: [{ id: 'id1' }] };
      const res = await SchedulesReferencesService.notification(notification, { ..._ctx, tenantID: undefined });

      // check
      chai.expect(res.status, serviceName).to.equal(400);
      chai.expect(res.error.message, serviceName).to.include('Missing tenant');
    }
  }).timeout(10000);

  /**
   * the notifications of the other services are ignored (no reference to them), an invalid one is refused
   */
  it('should ignore other services and refuse an invalid notification', async () => {
    // call: another service
    const res = await SchedulesReferencesService.notification(
      { serviceName: 'events', modified: [{ id: 'event1' }] },
      _ctx
    );
    chai.expect(res).to.deep.equal({ status: 200, value: false });

    // call: no service name
    const resInvalid = await SchedulesReferencesService.notification({ modified: [{ id: 'schedule1' }] }, _ctx);
    chai.expect(resInvalid.status).to.equal(400);
    chai.expect(resInvalid.error.message).to.equal('Failed to validate schema. Error: "serviceName" is required');
  }).timeout(10000);
});
