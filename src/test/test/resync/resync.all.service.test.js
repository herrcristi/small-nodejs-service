const sinon = require('sinon');
const chai = require('chai');

const DbOpsUtils = require('../../../core/utils/db-ops.utils.js');
const ResyncAllService = require('../../../services/resync/resync.all.service.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const ResyncJobsService = require('../../../services/resync/resync.jobs.service.js');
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
  const lockedSchool = { id: 'school1', lockID: 'L1' };
  const names = ['users', 'students', 'groups'];
  let clock = null;

  // the entries of the collection of the school, as the database has them
  let saved = [];
  const getEntry = (targetServiceName, isRegular = false, jobID = 'job1') => {
    const job = { id: `${targetServiceName} of ${jobID}`, jobID, tenantID: 'portal' };
    return { id: `${targetServiceName} ${jobID}`, targetServiceName, job, isRegular };
  };
  const getSavedIDs = () => saved.map(({ id }) => id);
  const getInnerJob = ({ targetServiceName, job }) => {
    return { id: job.id, jobID: job.jobID, targetServiceName, _ctx: { ..._ctx, tenantID: 'portal' } };
  };
  const getCalled = () => ResyncTargetsService.resyncTargetService.args.map(([, innerJob]) => innerJob);

  before(async function () {});

  beforeEach(async function () {
    clock = sinon.useFakeTimers({ now, toFake: ['Date'] });
    sinon.stub(ResyncDatabase, 'collection').resolves({});
    sinon.stub(ResyncSchoolsService, 'extendSchoolLock').resolves({ status: 200, value: true });
    sinon.stub(ResyncSchoolsService, 'setSchoolWaitsForResync').resolves({ status: 200, value: {} });
    sinon.stub(ResyncTargetsService, 'getTargetServicesNames').returns(names);
    sinon.stub(ResyncTargetsService, 'resyncTargetService').resolves({ status: 200, value: 1 });
    sinon.stub(ResyncJobsService, 'postInternal').callsFake(async (targetServiceName) => {
      return { status: 201, value: { id: 'internal', targetServiceName } };
    });

    // the database: the ones with or without a job, by id, by service, by job
    saved = names.map((name) => getEntry(name));
    sinon.stub(DbOpsUtils, 'getAll').callsFake(async (config, { filter, limit }) => {
      const hasJob = Boolean(filter.job);
      const values = saved.filter(({ id, job }) => Boolean(job) === hasJob && !filter.id?.$nin.includes(id));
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
    const entries = saved.map(({ targetServiceName, job }) => ({ targetServiceName, job, isRegular: true, expiresAt }));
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
   * each service with its inner job, no ids are sent; what was saved for a service before its start is deleted with it
   */
  it('should call each service with its inner job', async () => {
    const entries = saved;
    ResyncTargetsService.resyncTargetService.callsFake(async () => {
      clock.tick(60 * 1000); // the work takes a minute
      return { status: 200, value: 1 };
    });

    // call
    const res = await ResyncAllService.resyncAll(lockedSchool, _ctx);

    // check: everything is updated since the start
    chai.expect(res).to.deep.equal({ status: 200, value: now.toISOString() });
    chai
      .expect(ResyncTargetsService.resyncTargetService.args)
      .to.deep.equal(entries.map((entry) => [lockedSchool, getInnerJob(entry), {}, _ctx]));
    chai.expect(getSavedIDs()).to.deep.equal([]);

    // the notifications of the students, the second service; not the ones of the schools: they are for every school
    const savedBefore = {
      job: null,
      referenceServiceName: { $ne: 'schools' },
      createdTimestamp: { $lt: '2026-12-28T10:01:00.000Z' },
    };
    const filter = { targetServiceName: 'students', $or: [{ id: 'students job1' }, savedBefore] };
    chai.expect(DbOpsUtils.deleteAll.secondCall.args[1]).to.deep.equal({ filter });

    // nothing is saved: nothing is done
    ResyncTargetsService.resyncTargetService.resetHistory();
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal({ status: 200, value: null });
    chai.expect(getCalled()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * a service fails: the next ones are done; the one of an admin is not done again, a regular one stays, without its
   * job
   */
  it('should do again only a regular one', async () => {
    ResyncTargetsService.resyncTargetService.onFirstCall().resolves(fail);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal({ status: 200, value: null });
    chai.expect(getCalled()).to.have.length(3);
    chai.expect(getSavedIDs()).to.deep.equal([]);

    // a regular one: the failure is returned
    saved = names.map((name) => getEntry(name, true));
    ResyncTargetsService.resyncTargetService.reset();
    ResyncTargetsService.resyncTargetService.resolves({ status: 200, value: 1 });
    ResyncTargetsService.resyncTargetService.onSecondCall().resolves(fail);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(fail);
    chai.expect(getCalled()).to.have.length(3);
    chai.expect(saved).to.deep.equal([{ ...getEntry('students', true), job: null }]);

    // the next time only this service, with a job that the admins do not see; its job can not be created either
    ResyncTargetsService.resyncTargetService.resetHistory();
    ResyncJobsService.postInternal.onSecondCall().resolves(fail);
    ResyncTargetsService.resyncTargetService.onFirstCall().resolves(cancelled);
    for (const failure of [cancelled, fail]) {
      chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(failure);
      chai.expect(getSavedIDs()).to.deep.equal(['students job1']);
    }
    chai.expect(getCalled()).to.deep.equal([{ id: 'internal', targetServiceName: 'students' }]);

    // it answers
    ResyncTargetsService.resyncTargetService.reset();
    ResyncTargetsService.resyncTargetService.resolves({ status: 200, value: 1 });
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal({ status: 200, value: null });
    chai.expect(getSavedIDs()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * an admin asks for a resync after a regular one has failed: the students are called once, for both
   */
  it('should do the ones that have failed with the next one', async () => {
    saved = [{ ...getEntry('students', true, 'job0'), job: null }, ...saved];
    const res = await ResyncAllService.resyncAll(lockedSchool, _ctx);
    chai.expect(res).to.deep.equal({ status: 200, value: now.toISOString() });
    chai.expect(getCalled().map(({ targetServiceName }) => targetServiceName)).to.deep.equal(names);
    chai.expect(getSavedIDs()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * its job is cancelled: the other services of this job are not called; another resync of the school is still done
   */
  it('should stop when its job is cancelled', async () => {
    saved = [...saved, getEntry('users', false, 'job2')];
    ResyncTargetsService.resyncTargetService.onSecondCall().resolves(cancelled);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal({ status: 200, value: null });
    chai.expect(getCalled().map(({ id }) => id)).to.deep.equal(['users of job1', 'students of job1', 'users of job2']);
    chai.expect(getSavedIDs()).to.deep.equal([]);
  }).timeout(10000);

  /**
   * another process has the school now: everything stays saved for it, also the one that has just failed here; a
   * failure of the database stops the work too
   */
  it('should leave the rest to the process that has the school', async () => {
    const taken = { status: 409, error: { message: 'Taken' } };
    ResyncTargetsService.resyncTargetService.resolves(taken);
    ResyncSchoolsService.extendSchoolLock.resolves(taken);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(taken);
    chai.expect(getSavedIDs()).to.deep.equal(['users job1', 'students job1', 'groups job1']);
    chai.expect(getCalled()).to.have.length(1);

    ResyncSchoolsService.extendSchoolLock.resolves({ status: 200, value: true });
    DbOpsUtils.deleteAll.resolves(fail);
    for (const result of [fail, cancelled, { status: 200, value: 1 }]) {
      ResyncTargetsService.resyncTargetService.resolves(result);
      chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(fail);
    }
    DbOpsUtils.put.resolves(fail);
    saved = [getEntry('users', true)];
    ResyncTargetsService.resyncTargetService.resolves(taken);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(fail);
    DbOpsUtils.getAll.resolves(fail);
    chai.expect(await ResyncAllService.resyncAll(lockedSchool, _ctx)).to.deep.equal(fail);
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
