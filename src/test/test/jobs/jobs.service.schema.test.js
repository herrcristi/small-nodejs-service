const chai = require('chai');

const JobsService = require('../../../services/jobs/jobs.service.js');

describe('Jobs Service schema', function () {
  const { Post, PutProgress, PutState } = JobsService.Validators;

  // the message of a value that is refused, undefined when it is accepted
  const getError = (schema, value) => schema.validate(value).error?.details[0].message;

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * a job has a name and at least one inner job, on two levels at most
   */
  it('should validate post schema', async () => {
    // accepted: one inner job; two levels
    chai.expect(getError(Post, { name: 'resync', innerJobs: [{ name: 'students' }] })).to.equal(undefined);
    const groups = { name: 'groups', innerJobs: [{ name: 'names' }, { name: 'members' }] };
    chai.expect(getError(Post, { name: 'resync', innerJobs: [{ name: 'students' }, groups] })).to.equal(undefined);

    // refused: no name, no inner jobs
    chai.expect(getError(Post, { innerJobs: [{ name: 'students' }] })).to.equal('"name" is required');
    chai.expect(getError(Post, { name: 'resync' })).to.equal('"innerJobs" is required');
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: [] }))
      .to.equal('"innerJobs" must contain at least 1 items');
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: [{ name: 'groups', innerJobs: [] }] }))
      .to.equal('"innerJobs[0].innerJobs" must contain at least 1 items');

    // refused: a third level of inner jobs, too many of them, a state set by the caller
    const names = { name: 'names', innerJobs: [{ name: 'first' }] };
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: [{ name: 'groups', innerJobs: [names] }] }))
      .to.equal('"innerJobs[0].innerJobs[0].innerJobs" is not allowed');
    const many = Array.from({ length: 101 }, (value, index) => ({ name: `part ${index}` }));
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: many }))
      .to.equal('"innerJobs" must contain less than or equal to 100 items');
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: [{ name: 'students', state: 'success' }] }))
      .to.equal('"innerJobs[0].state" is not allowed');
  }).timeout(10000);

  /**
   * the quotas of the inner jobs of the same parent: all of them, 100 in all, or none
   */
  it('should validate the quotas', async () => {
    const getInnerJobs = (quotas) => quotas.map((quota, index) => ({ name: `part ${index}`, quota }));
    const refused = 'must have the quota of every inner job, 100 in all, or no quota';

    // accepted
    for (const quotas of [[100], [40, 60], [33.33, 33.33, 33.33], [undefined, undefined]]) {
      chai.expect(getError(Post, { name: 'resync', innerJobs: getInnerJobs(quotas) })).to.equal(undefined);
    }

    // refused: not 100 in all, one without a quota
    for (const quotas of [[50], [40, 40], [60, 60], [100, undefined]]) {
      chai
        .expect(getError(Post, { name: 'resync', innerJobs: getInnerJobs(quotas) }))
        .to.equal(`"innerJobs" ${refused}`);
    }

    // refused: on the second level too
    const groups = { name: 'groups', innerJobs: getInnerJobs([10, 20]) };
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: [groups] }))
      .to.equal(`"innerJobs[0].innerJobs" ${refused}`);

    // refused: nothing or less
    chai
      .expect(getError(Post, { name: 'resync', innerJobs: getInnerJobs([0, 100]) }))
      .to.equal('"innerJobs[0].quota" must be greater than 0');
  }).timeout(10000);

  /**
   * a progress: a percentage from 0 to 100, a state that is not the first one
   */
  it('should validate put progress schema', async () => {
    // accepted
    for (const state of ['started', 'inprogress', 'success', 'cancelled', 'failed']) {
      chai.expect(getError(PutProgress, { state })).to.equal(undefined);
    }
    chai.expect(getError(PutProgress, { percentage: 0 })).to.equal(undefined);
    chai.expect(getError(PutProgress, { percentage: 99.5, state: 'inprogress' })).to.equal(undefined);

    // refused
    chai.expect(getError(PutProgress, {})).to.equal('"value" must have at least 1 key');
    chai.expect(getError(PutProgress, { percentage: 101 })).to.equal('"percentage" must be less than or equal to 100');
    chai.expect(getError(PutProgress, { percentage: -1 })).to.include('must be greater than or equal to 0');
    chai.expect(getError(PutProgress, { state: 'notstarted' })).to.include('"state" must be one of');
  }).timeout(10000);

  /**
   * the state of a job is set only to end it before its inner jobs
   */
  it('should validate put state schema', async () => {
    chai.expect(getError(PutState, { state: 'cancelled' })).to.equal(undefined);
    chai.expect(getError(PutState, { state: 'failed' })).to.equal(undefined);

    chai.expect(getError(PutState, {})).to.equal('"state" is required');
    chai.expect(getError(PutState, { state: 'success' })).to.equal('"state" must be one of [cancelled, failed]');
    chai.expect(getError(PutState, { state: 'failed', percentage: 10 })).to.equal('"percentage" is not allowed');
  }).timeout(10000);
});
