const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const SchedulesConstants = require('../../../services/schedules/schedules.constants.js');
const SchedulesReferencesService = require('../../../services/schedules/schedules.references.service.js');

const TestsUtils = require('../../tests.utils.js');

/**
 * the resync of the lists of the schedules (their professors, groups and students): how its work ends; what it updates
 * is tested with the database (functional.resync.test.js)
 */
describe('Resync Schedules Lists', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const error = { status: 500, error: { message: 'Failed', error: new Error('Failed') } };
  const cancelled = { status: 410, error: { message: 'Cancelled', error: new Error('Cancelled') } };
  const success = { status: 200, value: {} };
  const none = { status: 200, value: [] };
  const changedOne = { status: 200, value: 1, ids: ['one'] };
  const readPrimary = { readPreference: DbOpsUtils.Constants.ReadPrimary };
  const keepModifiedCount = { keepModifiedCount: true };

  // hasNewIDs: a professor or a student can get another id
  const { ResyncProfessorsChunkSize, ResyncGroupsChunkSize, ResyncStudentsChunkSize } = SchedulesConstants;
  const lists = [
    { name: 'professors', rest: ProfessorsRest, chunkSize: ResyncProfessorsChunkSize, hasNewIDs: true },
    { name: 'groups', rest: GroupsRest, chunkSize: ResyncGroupsChunkSize, hasNewIDs: false },
    { name: 'students', rest: StudentsRest, chunkSize: ResyncStudentsChunkSize, hasNewIDs: true },
  ];

  const resync = async (info, putJob) => await TestsUtils.resync(SchedulesReferencesService, info, _ctx, putJob);
  const getObjs = (count) => Array.from({ length: count }, (_, i) => ({ id: `id${i}`, modifiedCount: i }));
  const getIDs = (objs) => objs.map(({ id }) => id);

  /**
   * the schedules, in one read, only for a list; the other lists are empty
   * getAnswer: the answer of the read of the schedules with this list
   */
  const setSchedules = (name, getAnswer) => {
    DbOpsUtils.enumAll.callsFake(async (config, filter, iterator) => {
      if (!filter.projection[`${name}.id`] || iterator.isRead) {
        return none;
      }

      iterator.isRead = true;
      return getAnswer();
    });
  };

  before(async function () {});

  beforeEach(async function () {
    // the school has no classes and no locations (resync.classes.test.js, resync.locations.test.js)
    sinon.stub(ClassesRest, 'enumAll').resolves(none);
    sinon.stub(LocationsRest, 'enumAll').resolves(none);

    lists.forEach(({ rest }) => sinon.stub(rest, 'getAllByIDs').resolves(none));
    sinon.stub(ProfessorsRest, 'getAll').resolves(none);
    sinon.stub(StudentsRest, 'getAll').resolves(none);
    sinon.stub(DbOpsUtils, 'enumAll').resolves(none);
    sinon.stub(DbOpsUtils, 'putManyReferences').callsFake(async (config, ref, referencedObjs) => ({
      status: 200,
      value: referencedObjs.length,
    }));
    sinon.stub(DbOpsUtils, 'updateManyReferencesID').resolves(changedOne);
    sinon.stub(DbOpsUtils, 'deleteManyReferences').resolves(changedOne);
    sinon.stub(SchedulesRest, 'raiseNotification').resolves({ status: 200, value: true });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * all the schedules: only the objects that they have are read, each one once, and the schedules lose the deleted one
   */
  it('should resync a list of all the schedules', async () => {
    for (const { name, rest, chunkSize } of lists) {
      // stub: two reads of the schedules; the objects of the first one are more than a chunk, the second one has one of
      // them again, and a deleted one
      const objs = getObjs(chunkSize + 1);
      const reads = [[{ id: 'one', [name]: objs }], [{ id: 'two', [name]: [objs[0], { id: 'deleted' }] }], []];
      DbOpsUtils.enumAll.callsFake(async (config, filter, iterator) => {
        if (!filter.projection[`${name}.id`]) {
          return none;
        }

        iterator.index = (iterator.index ?? -1) + 1;
        return { status: 200, value: reads[iterator.index] };
      });
      rest.getAllByIDs.callsFake(async (ids) => ({
        status: 200,
        value: objs.filter(({ id }) => ids.includes(id)),
      }));

      // call: each object changes one schedule
      const res = await resync({});
      chai.expect([res.state, res.count], name).to.deep.equal(['success', chunkSize + 2]);

      // check: the objects are read by their ids, some at a time, on the primary
      const readIDs = rest.getAllByIDs.args.map(([ids]) => ids);
      const ids = getIDs(objs);
      chai.expect(readIDs, name).to.deep.equal([ids.slice(0, chunkSize), ids.slice(chunkSize), ['deleted']]);
      const [, projection, , options] = rest.getAllByIDs.firstCall.args;
      chai.expect(projection, name).to.include({ id: 1, modifiedCount: 1, _id: 0 });
      chai.expect(options, name).to.deep.equal(readPrimary);

      // the schedules that have an older one are updated, in one call for each chunk (no targetsIDs: nobody gets or
      // loses it); a call without objects writes nothing
      const { putManyReferences, deleteManyReferences } = DbOpsUtils;
      const calls = putManyReferences.args.filter(([, , referencedObjs]) => referencedObjs.length);
      const updates = calls.map(([config, ref, referencedObjs]) => [config.serviceName, ref.fieldName, referencedObjs]);
      const referencedObjs = objs.map((objInfo) => ({ objInfo }));
      chai.expect(updates, name).to.deep.equal([
        ['schedules', `${name}[]`, referencedObjs.slice(0, chunkSize)],
        ['schedules', `${name}[]`, referencedObjs.slice(chunkSize)],
      ]);

      // they lose the deleted one
      const [config, ref, deletedObj] = deleteManyReferences.firstCall.args;
      chai.expect([config.serviceName, ref.fieldName], name).to.deep.equal(['schedules', `${name}[]`]);
      chai.expect(deletedObj, name).to.deep.equal({ id: 'deleted' });
      chai.expect(deleteManyReferences.callCount, name).to.equal(1);

      // the schedules keep their modifiedCount (putManyReferences never changes it)
      chai.expect(deleteManyReferences.firstCall.args[4], name).to.deep.equal(keepModifiedCount);

      // no other service keeps the lists of the schedules
      chai.expect(SchedulesRest.raiseNotification.callCount, name).to.equal(0);

      sinon.resetHistory();
      rest.getAllByIDs.resolves(none);
    }
  }).timeout(10000);

  /**
   * a student (or a professor) that got another id: the schedules with the previous one get the new id, then its other
   * fields, before the ids that are not found are removed; its notification has both ids
   */
  it('should put the new id of a student', async () => {
    for (const { name, rest } of lists.filter(({ hasNewIDs }) => hasNewIDs)) {
      // stub: jane is found by her new id, and by the previous one
      const jane = { id: 'jane', user: { id: 'jane', name: 'Jane' }, modifiedCount: 5 };
      rest.getAllByIDs.resolves({ status: 200, value: [jane] });
      rest.getAll.resolves({ status: 200, value: [{ ...jane, previousID: 'old1' }] });

      // call
      const previousIDs = [{ id: 'jane', previousID: 'old1' }];
      const res = await resync({ referenceServiceName: name, referenceIDs: ['jane'], previousIDs });
      chai.expect(res.state, name).to.equal('success');

      // check
      chai.expect(rest.getAllByIDs.firstCall.args[0], name).to.deep.equal(['jane', 'old1']);
      const [query, , options] = rest.getAll.firstCall.args;
      const fields = 'id,name,type,status,user,createdTimestamp,modifiedCount,previousID';
      chai.expect(query, name).to.equal(`previousID=string(old1)&projection=${fields}`);
      chai.expect(options, name).to.deep.equal(readPrimary);
      const { putManyReferences, updateManyReferencesID, deleteManyReferences } = DbOpsUtils;
      chai.expect(updateManyReferencesID.firstCall.args.slice(2, 4), name).to.deep.equal(['old1', 'jane']);
      chai.expect(updateManyReferencesID.firstCall.args[5], name).to.deep.equal(keepModifiedCount);
      chai.expect(putManyReferences.lastCall.args[2], name).to.deep.equal([{ objInfo: jane }]);
      sinon.assert.callOrder(updateManyReferencesID, putManyReferences, deleteManyReferences);

      // all of them are found: no search by the previous id
      sinon.resetHistory();
      await resync({ referenceServiceName: name, referenceIDs: ['jane'] });
      chai.expect([rest.getAll.callCount, deleteManyReferences.callCount], name).to.deep.equal([0, 0]);
    }
  }).timeout(10000);

  /**
   * the job is cancelled: the work stops at its next step
   */
  it('should stop when the job is cancelled', async () => {
    for (const [index, { name, rest, chunkSize }] of lists.entries()) {
      // all the schedules, cancelled at the first step: the next lists are not read
      const objs = getObjs(chunkSize + 1);
      setSchedules(name, () => ({ status: 200, value: [{ id: 'one', [name]: objs }] }));
      const res = await resync({}, () => cancelled);
      chai.expect([res.state, res.updatesCount, rest.getAllByIDs.callCount], name).to.deep.equal(['failed', 1, 1]);
      const readNames = DbOpsUtils.enumAll.args.map(([, { projection }]) => Object.keys(projection).at(-1));
      const nextNames = lists.slice(index + 1).map((list) => `${list.name}.id`);
      nextNames.forEach((nextName) => chai.expect(readNames, name).to.not.include(nextName));

      // some of them, cancelled at the first step
      rest.getAllByIDs.resetHistory();
      const resIDs = await resync({ referenceServiceName: name, referenceIDs: getIDs(objs) }, () => cancelled);
      chai.expect([resIDs.state, rest.getAllByIDs.callCount], name).to.deep.equal(['failed', 1]);
      sinon.resetHistory();
    }
  }).timeout(10000);

  /**
   * a call that fails, or throws, ends the work and the job; nothing is taken for deleted; the other lists are still
   * updated
   */
  it('should fail when a step fails', async () => {
    for (const { name, rest, hasNewIDs } of lists) {
      const { putManyReferences, updateManyReferencesID, deleteManyReferences } = DbOpsUtils;
      const getState = async (putJob) =>
        (await resync({ referenceServiceName: name, referenceIDs: ['jane', 'old1'] }, putJob)).state;
      const jane = { id: 'jane', modifiedCount: 5 };

      // the objects are not read, or the read throws: nothing is written
      rest.getAllByIDs.resolves(error);
      chai.expect(await getState(), name).to.equal('failed');
      rest.getAllByIDs.rejects(new Error('Failed'));
      chai.expect(await getState(), name).to.equal('failed');
      chai.expect([putManyReferences.callCount, deleteManyReferences.callCount], name).to.deep.equal([0, 0]);

      // the schedules are not updated
      rest.getAllByIDs.resolves({ status: 200, value: [jane] });
      putManyReferences.resolves(error);
      chai.expect(await getState(), name).to.equal('failed');
      putManyReferences.resolves(changedOne);

      // the ones with another id are not read, or their schedules do not get it: the previous id is not removed
      if (hasNewIDs) {
        rest.getAll.resolves(error);
        chai.expect(await getState(), name).to.equal('failed');
        rest.getAll.resolves({ status: 200, value: [{ ...jane, previousID: 'old1' }] });
        updateManyReferencesID.resolves(error);
        chai.expect(await getState(), name).to.equal('failed');
        updateManyReferencesID.resolves(changedOne);
        rest.getAll.resolves(none);
      }
      chai.expect(deleteManyReferences.callCount, name).to.equal(0);

      // a deleted one is not removed
      deleteManyReferences.resolves(error);
      chai.expect(await getState(), name).to.equal('failed');
      deleteManyReferences.resolves(changedOne);

      // the schedules are not read: the other lists are still done
      setSchedules(name, () => error);
      const res = await resync({}, () => success);
      chai.expect(res.state, name).to.equal('failed');
      const readNames = DbOpsUtils.enumAll.args.map(([, { projection }]) => Object.keys(projection).at(-1));
      chai.expect(readNames, name).to.include.members(['professors.id', 'groups.id', 'students.id']);
      rest.getAllByIDs.resolves(none);
      sinon.resetHistory();
    }
  }).timeout(10000);
});
