const chai = require('chai');

const JobsService = require('../../../services/jobs/jobs.service.js');

describe('Jobs Service schema', function () {
  const { Post, Put, Patch, PutState, PatchState } = JobsService.Validators;

  const job = { jobType: 'resync', titleID: 'resync' };

  // the message of a value that is refused, undefined when it is accepted
  const getError = (schema, value) => schema.validate(value).error?.details[0].message;

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * a job has a type, a title and at least one inner job, on two levels at most
   */
  it('should validate post schema', async () => {
    // accepted: one inner job; two levels
    chai.expect(getError(Post, { ...job, innerJobs: [{ titleID: 'students' }] })).to.equal(undefined);
    const groups = { titleID: 'groups', innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] };
    chai.expect(getError(Post, { ...job, innerJobs: [{ titleID: 'students' }, groups] })).to.equal(undefined);

    // refused: no title, no inner jobs
    chai
      .expect(getError(Post, { jobType: 'resync', innerJobs: [{ titleID: 'students' }] }))
      .to.equal('"titleID" is required');
    chai.expect(getError(Post, job)).to.equal('"innerJobs" is required');
    chai.expect(getError(Post, { ...job, innerJobs: [] })).to.equal('"innerJobs" must contain at least 1 items');
    chai
      .expect(getError(Post, { ...job, innerJobs: [{ titleID: 'groups', innerJobs: [] }] }))
      .to.equal('"innerJobs[0].innerJobs" must contain at least 1 items');

    // refused: a third level of inner jobs, too many of them, a state set by the caller
    const names = { titleID: 'names', innerJobs: [{ titleID: 'first' }] };
    chai
      .expect(getError(Post, { ...job, innerJobs: [{ titleID: 'groups', innerJobs: [names] }] }))
      .to.equal('"innerJobs[0].innerJobs[0].innerJobs" is not allowed');
    const many = Array.from({ length: 101 }, (value, index) => ({ titleID: `part ${index}` }));
    chai
      .expect(getError(Post, { ...job, innerJobs: many }))
      .to.equal('"innerJobs" must contain less than or equal to 100 items');
    chai
      .expect(getError(Post, { ...job, innerJobs: [{ titleID: 'students', state: 'success' }] }))
      .to.equal('"innerJobs[0].state" is not allowed');
  }).timeout(10000);

  /**
   * the parentQuota of the inner jobs of the same parent: all of them, 100 in all, or none
   */
  it('should validate the quotas', async () => {
    const getInnerJobs = (quotas) => quotas.map((parentQuota, index) => ({ titleID: `part ${index}`, parentQuota }));
    const refused = 'must have the parentQuota of every inner job, 100 in all, or of none';

    // accepted
    for (const quotas of [[100], [40, 60], [33.33, 33.33, 33.33], [undefined, undefined]]) {
      chai.expect(getError(Post, { ...job, innerJobs: getInnerJobs(quotas) })).to.equal(undefined);
    }

    // refused: not 100 in all, one without it
    for (const quotas of [[50], [40, 40], [60, 60], [100, undefined]]) {
      chai.expect(getError(Post, { ...job, innerJobs: getInnerJobs(quotas) })).to.equal(`"innerJobs" ${refused}`);
    }

    // refused: on the second level too
    const groups = { titleID: 'groups', innerJobs: getInnerJobs([10, 20]) };
    chai.expect(getError(Post, { ...job, innerJobs: [groups] })).to.equal(`"innerJobs[0].innerJobs" ${refused}`);

    // refused: nothing or less
    chai
      .expect(getError(Post, { ...job, innerJobs: getInnerJobs([0, 100]) }))
      .to.equal('"innerJobs[0].parentQuota" must be greater than 0');
  }).timeout(10000);

  /**
   * the texts: a title, a message that can be empty, and their params (values only)
   */
  it('should validate the texts', async () => {
    const getPostError = (texts) => {
      const job = { jobType: 'resync', titleID: 'resync', innerJobs: [{ titleID: 'students' }] };
      return getError(Post, { ...job, ...texts });
    };

    // accepted
    chai.expect(getPostError({ messageID: 'jobs.resync.students' })).to.equal(undefined);
    chai.expect(getPostError({ messageID: '', params: { school: '', done: 5, isLast: true } })).to.equal(undefined);

    // refused: no title, no type, a param that is not a value, a name with a dot
    chai.expect(getPostError({ titleID: undefined })).to.equal('"titleID" is required');
    chai.expect(getPostError({ jobType: undefined })).to.equal('"jobType" is required');
    chai
      .expect(getPostError({ params: { school: { titleID: 'North' } } }))
      .to.include('"params.school" must be one of');
    chai.expect(getPostError({ params: { 'school.name': 'North' } })).to.equal('"params.school.name" is not allowed');
  }).timeout(10000);

  /**
   * a change of a service: any of the fields, at least one; the params only with the text they are for; the same fields
   * in the set of a patch
   */
  it('should validate put and patch schema', async () => {
    // accepted
    const accepted = [
      { percentage: 0 },
      { percentage: 99.5, state: 'inprogress' },
      { messageID: 'jobs.resync.done', params: { done: 5 } },
      { state: 'failed', percentage: 50, titleID: 'resync', messageID: 'no connection', params: { done: 5 } },
    ];
    for (const state of ['started', 'inprogress', 'success', 'cancelled', 'failed']) {
      accepted.push({ state });
    }
    for (const objInfo of accepted) {
      chai.expect(getError(Put, objInfo)).to.equal(undefined);
      chai.expect(getError(Patch, { set: objInfo })).to.equal(undefined);
    }

    // refused
    const refused = [
      { objInfo: {}, message: 'must have at least 1 key' },
      { objInfo: { percentage: 101 }, message: 'must be less than or equal to 100' },
      { objInfo: { percentage: -1 }, message: 'must be greater than or equal to 0' },
      { objInfo: { state: 'notstarted' }, message: 'must be one of' },
      { objInfo: { parentQuota: 50 }, message: 'is not allowed' },
      { objInfo: { params: { done: 5 } }, message: '"params" must come with their "titleID" or "messageID"' },
    ];
    for (const { objInfo, message } of refused) {
      chai.expect(getError(Put, objInfo)).to.include(message);
      chai.expect(getError(Patch, { set: objInfo })).to.include(message);
    }
    chai.expect(getError(Patch, {})).to.equal('"set" is required');
    chai.expect(getError(Patch, { set: { percentage: 5 }, unset: ['messageID'] })).to.equal('"unset" is not allowed');
  }).timeout(10000);

  /**
   * a change of an admin: only a cancel
   */
  it('should validate put and patch state schema', async () => {
    chai.expect(getError(PutState, { state: 'cancelled' })).to.equal(undefined);
    chai.expect(getError(PatchState, { set: { state: 'cancelled' } })).to.equal(undefined);

    chai.expect(getError(PutState, {})).to.equal('"state" is required');
    chai.expect(getError(PutState, { state: 'failed' })).to.equal('"state" must be [cancelled]');
    chai.expect(getError(PutState, { state: 'cancelled', messageID: 'x' })).to.equal('"messageID" is not allowed');
    chai.expect(getError(PatchState, {})).to.equal('"set" is required');
  }).timeout(10000);
});
