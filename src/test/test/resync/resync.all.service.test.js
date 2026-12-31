const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
const ResyncLocksService = require('../../../services/resync/resync.locks.service.js');
const ResyncSchoolsService = require('../../../services/resync/resync.schools.service.js');
const ResyncTargetsService = require('../../../services/resync/resync.targets.service.js');

/**
 * the resync of all the references of a school: it is saved, then it is done
 */
describe('Resync All Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', tenantID: 'school1' };
  const now = new Date('2026-12-28T10:00:00.000Z');
  const fail = { status: 500, error: { message: 'Failed' } };
  const cancelled = { status: 410, error: { message: 'Cancelled' } };
  const conflict = { status: 409, error: { message: 'Locked' } };
  const done = { status: 200, value: true };
  const notDone = { status: 200, value: false };
  const names = ['users', 'students', 'groups'];
  let clock = null;

  // the entries of the collection of the school, as the database has them
  let saved = [];
  const getEntry = (targetServiceName, isRegular = false, jobID = 'job1') => {
    const job = { id: `${targetServiceName} of ${jobID}`, jobID, tenantID: 'portal' };
    return { id: `${targetServiceName} ${jobID}`, targetServiceName, job, isRegular, startedAt: null };
  };
  const getSavedIDs = () => saved.map(({ id }) => id);
  const getInnerJob = ({ targetServiceName, job }) => {
    return { id: job.id, jobID: job.jobID, targetServiceName, _ctx: { ..._ctx, tenantID: 'portal' } };
  };
  const resync = async (name) => await ResyncAllService.resyncTargetService(name, _ctx);
  const getCalled = () => ResyncTargetsService.resyncTargetService.args.map(([, innerJob]) => innerJob);

  before(async function () {});

  beforeEach(async function () {
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(ResyncDatabase, 'collection').resolves({});
    sinon.stub(ResyncLocksService, 'lockForResync').callsFake(async (targetServiceName) => {
      return { status: 200, value: { id: `school1_${targetServiceName}`, lockID: 'L1' } };
    });
    sinon.stub(ResyncLocksService, 'extendLock').resolves({ status: 200, value: true });
    sinon.stub(ResyncLocksService, 'unlock').resolves({ status: 200, value: {} });
    sinon.stub(ResyncSchoolsService, 'setSchoolWaitsForResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncTargetsService, 'getTargetServicesNames').returns(names);
    sinon.stub(ResyncTargetsService, 'resyncTargetService').resolves({ status: 200, value: 1 });
    sinon.stub(ResyncJobsService, 'postInternal').callsFake(async (targetServiceName) => {
      return { status: 201, value: { id: 'internal', targetServiceName } };
    });

    // the database: by service, with a job
    saved = names.map((name) => getEntry(name));
    sinon.stub(DbOpsUtils, 'getAll').callsFake(async (config, { filter, limit }) => {
      const { targetServiceName: name, job: hasJob } = filter;
      const values = saved.filter(({ targetServiceName, job }) => {
        const isOfService = name.$in ? name.$in.includes(targetServiceName) : name === targetServiceName;
        return isOfService && (!hasJob || job);
      });
      return { status: 200, value: values.slice(0, limit || values.length) };
    });
    sinon.stub(DbOpsUtils, 'deleteAll').callsFake(async (config, { filter }) => {
      const isDeleted = ({ id, job, targetServiceName }) => {
        const isOfService = targetServiceName === filter.targetServiceName;
        const isDone = isOfService && (id === filter.$or?.[0].id || !job);
        return isDone || id === filter.id || (job && job.jobID === filter['job.jobID']);
      };
      saved = saved.filter((entry) => !isDeleted(entry));
      return { status: 200, value: 1 };
    });
    sinon.stub(DbOpsUtils, 'put').callsFake(async (config, objID, objInfo) => {
      saved = saved.map((entry) => (entry.id === objID ? { ...entry, ...objInfo } : entry));
      return { status: 200, value: {} };
    });
  });

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * an entry for each service, with its inner job; the school waits for it only after they were saved
   */
  it('should save the resync of a school', async () => {
    const stubPost = sinon
      .stub(DbOpsUtils, 'postAll')
      .callsFake(async (config, objs) => ({ status: 201, value: objs }));
    const innerJobs = saved.map(getInnerJob);
    const res = await ResyncAllService.post(innerJobs, { isRegular: true }, _ctx);

    chai.expect(res).to.deep.equal({ status: 201, value: 3 });
    const expiresAt = new Date('2027-01-04T10:00:00.000Z'); // 7 days
    const entries = saved.map(({ targetServiceName, job }) => ({
      targetServiceName,
      job,
      isRegular: true,
      startedAt: null,
      expiresAt,
    }));
    chai.expect(stubPost.firstCall.args[1]).to.deep.equal(entries);
    const { setSchoolWaitsForResync } = ResyncSchoolsService;
    chai.expect(setSchoolWaitsForResync.args).to.deep.equal([['school1', _ctx]]);
    chai.expect(setSchoolWaitsForResync.calledAfter(stubPost)).to.equal(true);

    // failures
    setSchoolWaitsForResync.resolves(fail);
    chai.expect(await ResyncAllService.post(innerJobs, { isRegular: true }, _ctx)).to.deep.equal(fail);
    setSchoolWaitsForResync.resetHistory();
    stubPost.resolves(fail);
    chai.expect(await ResyncAllService.post(innerJobs, { isRegular: true }, _ctx)).to.deep.equal(fail);
    chai.expect(setSchoolWaitsForResync.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * in progress: an entry that still has its job; not the ones that are only called again after a failure
   */
  it('should tell if a resync is in progress', async () => {
    chai.expect(await ResyncAllService.isInProgress(_ctx)).to.deep.equal({ status: 200, value: true });
    const [, { filter, limit }] = DbOpsUtils.getAll.firstCall.args;
    chai.expect(filter).to.deep.equal({
      referenceServiceName: null,
      targetServiceName: { $in: ResyncTargetsService.getServicesNames() },
      job: { $ne: null },
    });
    chai.expect(limit).to.equal(1);

    saved = [{ ...getEntry('students', true), job: null }];
    chai.expect(await ResyncAllService.isInProgress(_ctx)).to.deep.equal({ status: 200, value: false });
    DbOpsUtils.getAll.resolves(fail);
    chai.expect(await ResyncAllService.isInProgress(_ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * the target services in their order; the ones with a job first: they also do the one that has failed the last time
   */
  it('should give the next target service', async () => {
    const getNext = async (failedNames = []) => {
      const r = await ResyncAllService.getNextTargetServiceName(failedNames, _ctx);
      chai.expect(r.status).to.equal(200);
      return r.value;
    };
    chai.expect(await getNext()).to.equal('users');
    chai.expect(await getNext(['users'])).to.equal('students');
    saved[0].job = null;
    chai.expect(await getNext()).to.equal('students');
    saved = saved.slice(0, 1);
    chai.expect(await getNext()).to.equal('users');
    chai.expect(await getNext(['users'])).to.equal(null);
    saved = [];
    chai.expect(await getNext()).to.equal(null);

    DbOpsUtils.getAll.resolves(fail);
    chai.expect(await ResyncAllService.getNextTargetServiceName([], _ctx)).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a target service: it is locked, called with its inner job and without ids, its old entries are cleared, and it is
   * unlocked; the other target services are not touched
   */
  it('should call a target service without ids', async () => {
    const [, entry] = saved;
    ResyncTargetsService.resyncTargetService.callsFake(async () => {
      clock.tick(60 * 1000); // the work takes a minute
      return { status: 200, value: 1 };
    });

    // call
    chai.expect(await resync('students')).to.deep.equal(done);

    // check
    const locked = { id: 'school1_students', lockID: 'L1' };
    chai.expect(ResyncLocksService.lockForResync.args).to.deep.equal([['students', _ctx]]);
    const { resyncTargetService } = ResyncTargetsService;
    chai.expect(resyncTargetService.args).to.deep.equal([[locked, getInnerJob(entry), {}, _ctx]]);
    chai.expect(ResyncLocksService.extendLock.args).to.deep.equal([[locked, _ctx]]);
    chai.expect(ResyncLocksService.unlock.args).to.deep.equal([[locked, true, _ctx]]);
    chai.expect(getSavedIDs()).to.deep.equal(['users job1', 'groups job1']);

    // cleared: what was saved before the work has started; not the ones of the schools: they are for every school
    const savedBefore = {
      job: null,
      referenceServiceName: { $ne: 'schools' },
      createdTimestamp: { $lt: now.toISOString() },
    };
    const filter = { targetServiceName: 'students', $or: [{ id: 'students job1' }, savedBefore] };
    chai.expect(DbOpsUtils.deleteAll.args.map(([, info]) => info)).to.deep.equal([{ filter }]);

    // another process has just done it: it is not called
    chai.expect(await resync('students')).to.deep.equal(notDone);
    chai.expect(getCalled()).to.have.length(1);
    chai.expect(ResyncLocksService.unlock.lastCall.args[1]).to.equal(false);
  }).timeout(10000);

  /**
   * a process has stopped in the middle, and the target service has ended its work alone: another process goes on 6
   * minutes later, with the same job; what was saved in these 6 minutes stays, the target service did not see it
   */
  it('should clear only what was saved before the first start', async () => {
    ResyncTargetsService.resyncTargetService.onFirstCall().rejects(new Error('Stopped'));
    const startedAt = now.toISOString();
    let error = null;
    await resync('students').catch((e) => (error = e));
    chai.expect(error.message).to.equal('Stopped');
    chai.expect(saved[1].startedAt).to.equal(startedAt);

    clock.tick(6 * 60 * 1000);
    chai.expect(await resync('students')).to.deep.equal(done);
    const [{ id }, { createdTimestamp }] = DbOpsUtils.deleteAll.firstCall.args[1].filter.$or;
    chai.expect([id, createdTimestamp]).to.deep.equal(['students job1', { $lt: startedAt }]);
    chai.expect(DbOpsUtils.put.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * a failure: the one of an admin is not done again, they see it in the job; a regular one stays, without its job
   */
  it('should do again only a regular one', async () => {
    const { resyncTargetService } = ResyncTargetsService;
    resyncTargetService.resolves(fail);
    chai.expect(await resync('students')).to.deep.equal(notDone);
    chai.expect(getSavedIDs()).to.deep.equal(['users job1', 'groups job1']);
    chai.expect(ResyncLocksService.unlock.lastCall.args[1]).to.equal(false); // its notifications are still to be sent

    // a regular one; the status of the service is not taken for the one of the lock
    saved = [getEntry('students', true)];
    resyncTargetService.resolves(conflict);
    chai.expect(await resync('students')).to.deep.equal({ status: 500, error: conflict.error });
    const failedEntry = { ...getEntry('students', true), job: null, startedAt: null };
    chai.expect(saved).to.deep.equal([failedEntry]);
    chai.expect(ResyncLocksService.unlock.lastCall.args[1]).to.equal(false);

    // the next time with a job that the admins do not see; its job can not be created, or it is cancelled
    resyncTargetService.resetHistory();
    resyncTargetService.resolves(cancelled);
    ResyncJobsService.postInternal.onSecondCall().resolves(fail);
    for (const { error } of [cancelled, fail]) {
      chai.expect(await resync('students')).to.deep.equal({ status: 500, error });
      chai.expect(saved).to.deep.equal([failedEntry]);
    }
    chai.expect(getCalled()).to.deep.equal([{ id: 'internal', targetServiceName: 'students' }]);

    // it answers
    resyncTargetService.resolves({ status: 200, value: 1 });
    chai.expect(await resync('students')).to.deep.equal(done);
    chai.expect(saved).to.deep.equal([]);
  }).timeout(10000);

  /**
   * an admin asks for a resync after a regular one has failed: the students are called once, for both
   */
  it('should do the ones that have failed with the next one', async () => {
    saved = [{ ...getEntry('students', true, 'job0'), job: null }, ...saved];
    chai.expect(await resync('students')).to.deep.equal(done);
    chai.expect(getCalled().map(({ id }) => id)).to.deep.equal(['students of job1']);
    chai.expect(getSavedIDs()).to.deep.equal(['users job1', 'groups job1']);
  }).timeout(10000);

  /**
   * its job is cancelled: the other services of this job are not called; another resync of the school stays
   */
  it('should stop when its job is cancelled', async () => {
    saved = [...saved, getEntry('users', false, 'job2')];
    ResyncTargetsService.resyncTargetService.resolves(cancelled);
    chai.expect(await resync('users')).to.deep.equal(notDone);
    chai.expect(getSavedIDs()).to.deep.equal(['users job2']);
  }).timeout(10000);

  /**
   * another process has the target service, before the work or in the middle of it: everything stays saved for it; a
   * failure of the database stops the work too
   */
  it('should leave the rest to the process that has the target service', async () => {
    const [entry] = saved;
    ResyncLocksService.lockForResync.onFirstCall().resolves(conflict);
    chai.expect(await resync('users')).to.deep.equal(conflict);
    chai.expect(getCalled()).to.deep.equal([]);
    chai.expect(ResyncLocksService.unlock.callCount).to.equal(0);

    for (const result of [conflict, { status: 200, value: 1 }]) {
      ResyncTargetsService.resyncTargetService.resolves(result);
      ResyncLocksService.extendLock.resolves(conflict);
      chai.expect(await resync('users')).to.deep.equal(conflict);
      chai.expect(getSavedIDs()).to.deep.equal(['users job1', 'students job1', 'groups job1']);
    }

    ResyncLocksService.extendLock.resolves({ status: 200, value: true });
    DbOpsUtils.deleteAll.resolves(fail);
    for (const result of [fail, cancelled, { status: 200, value: 1 }]) {
      ResyncTargetsService.resyncTargetService.resolves(result);
      chai.expect(await resync('users')).to.deep.equal(fail);
    }

    // the time of its start, then its failure can not be saved
    DbOpsUtils.put.resolves(fail);
    ResyncTargetsService.resyncTargetService.resolves(cancelled);
    for (const startedAt of [null, now.toISOString()]) {
      saved = [{ ...entry, job: null, isRegular: true, startedAt }];
      chai.expect(await resync('users')).to.deep.equal(fail);
    }
    DbOpsUtils.getAll.resolves(fail);
    chai.expect(await resync('users')).to.deep.equal(fail);
  }).timeout(10000);

  /**
   * a deleted school: the jobs of what waits are ended, they can be in the job of all the schools
   */
  it('should end the jobs of a deleted school', async () => {
    const stubEnd = sinon.stub(ResyncJobsService, 'endAll').resolves();
    const innerJobs = saved.map(getInnerJob);
    saved.push({ ...getEntry('students', true, 'job0'), job: null });
    chai.expect(await ResyncAllService.endAllJobs(_ctx)).to.deep.equal({ status: 200, value: 3 });
    chai.expect(stubEnd.args).to.deep.equal([[innerJobs, 'success']]);

    DbOpsUtils.getAll.resolves(fail);
    chai.expect(await ResyncAllService.endAllJobs(_ctx)).to.deep.equal(fail);
  }).timeout(10000);
});
