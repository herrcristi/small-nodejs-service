const chai = require('chai');

const TranslationsUtils = require('../../../core/utils/translations.utils.js');

const JobsUtils = require('../../../services/jobs/jobs.utils.js');

/**
 * the rules of the jobs, without the database: the job resync has the inner jobs students (40) and groups (60), which has
 * the inner jobs names and members (50 each)
 */
describe('Jobs Utils', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Jobs', tenantID: 'school1' };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {});

  after(async function () {});

  /**
   * a parent ends when all its inner jobs ended; failed is stronger than cancelled, which is stronger than success
   */
  it('should get the state of a parent from its inner jobs', async () => {
    const cases = [
      { states: ['success', 'inprogress'], state: null },
      { states: ['failed', 'started'], state: null },
      { states: ['cancelled', 'notstarted'], state: null },
      { states: ['success', 'success'], state: 'success' },
      { states: ['success', 'cancelled'], state: 'cancelled' },
      { states: ['cancelled', 'failed', 'success'], state: 'failed' },
      { states: [], state: 'cancelled' }, // no inner jobs left: nothing succeeded
    ];
    for (const { states, state } of cases) {
      chai.expect(JobsUtils.getEndState(states), `${states}`).to.equal(state);
    }
  }).timeout(10000);

  /**
   * the state and the percentage of a change go together
   */
  it('should get the change of an inner job', async () => {
    const cases = [
      { objInfo: { percentage: 60 }, change: { state: 'inprogress', percentage: 60 } },
      { objInfo: { percentage: 0 }, change: { state: 'inprogress', percentage: 0 } },
      { objInfo: { state: 'started' }, change: { state: 'started' } },
      { objInfo: { state: 'started', percentage: 5 }, change: { state: 'inprogress', percentage: 5 } },
      { objInfo: { state: 'success' }, change: { state: 'success', percentage: 100 } },
      { objInfo: { state: 'success', percentage: 80 }, change: { state: 'success', percentage: 100 } },
      { objInfo: { state: 'failed', percentage: 80 }, change: { state: 'failed', percentage: 80 } },
      { objInfo: { messageID: 'almost done' }, change: { messageID: 'almost done' } }, // only the message
    ];
    for (const { objInfo, change } of cases) {
      chai.expect(JobsUtils.getInnerJobChange(objInfo), JSON.stringify(objInfo)).to.deep.equal(change);
    }
  }).timeout(10000);

  /**
   * the texts are translated with the params of the same change; only what is in the change; an empty message stays empty
   */
  it('should translate what is shown', async () => {
    // a text that is not in src/translations is used as it is
    const objInfo = { titleID: 'Fix {school}', messageID: '{done} of {total}', params: { school: 'North', done: 5 } };
    const res = JobsUtils.translate(objInfo, _ctx);
    chai.expect(res['_lang_en.title']).to.equal('Fix North');
    chai.expect(res['_lang_en.message']).to.equal('5 of {total}');
    chai.expect(res).to.not.have.property('_lang_en.state');

    // the state, in every language
    await TranslationsUtils.initStrings('en', 'translations/en.json');
    await TranslationsUtils.initStrings('ro', 'translations/ro.json');
    chai.expect(JobsUtils.translate({ state: 'inprogress', messageID: '' }, _ctx)).to.deep.equal({
      state: 'inprogress',
      messageID: '',
      '_lang_en.state': 'In progress',
      '_lang_en.message': '',
      '_lang_ro.state': 'În desfășurare',
      '_lang_ro.message': '',
    });
  }).timeout(10000);

  /**
   * the inner jobs of both levels as they are saved: each one with its part of its parent and of the job; without quotas
   * they share the parent equally
   */
  it('should get the inner jobs to post', async () => {
    const groups = { titleID: 'groups', quota: 60, innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] };
    const innerJobs = [{ titleID: 'students', quota: 40 }, groups];

    // call
    const res = JobsUtils.getInnerJobsToPost('job1', { id: 'job1', jobQuota: 100 }, innerJobs);

    // check
    const groupsID = res[1].id;
    chai
      .expect(res.map((o) => [o.titleID, o.parentID, o.position, o.quota, o.jobQuota, o.hasInnerJobs]))
      .to.deep.equal([
        ['students', 'job1', 0, 40, 40, false],
        ['groups', 'job1', 1, 60, 60, true],
        ['names', groupsID, 0, 50, 30, false],
        ['members', groupsID, 1, 50, 30, false],
      ]);
    for (const innerJob of res) {
      chai.expect(innerJob).to.include({ jobID: 'job1', type: 'inner-job', state: 'notstarted', percentage: 0 });
      chai.expect(innerJob).to.not.have.property('innerJobs');
    }

    // case: the only one is all of its parent
    const [only] = JobsUtils.getInnerJobsToPost('job1', { id: 'job1', jobQuota: 100 }, [{ titleID: 'students' }]);
    chai.expect(only.quota).to.equal(100);
  }).timeout(10000);

  /**
   * a job as it is answered: its inner jobs in it, in their order, without the fields of the service
   */
  it('should get the answer of a job with its inner jobs', async () => {
    const inner = { jobID: 'job1', expiresAt: new Date(), jobQuota: 30, hasInnerJobs: false };
    const job = { _id: 'x', id: 'job1', percentage: 33.333333333333336, expiresAt: new Date() };
    const innerJobs = [
      { ...inner, id: 'members1', parentID: 'groups1', position: 1, quota: 50, percentage: 0 },
      { ...inner, id: 'names1', parentID: 'groups1', position: 0, quota: 50, percentage: 100.00000000000001 },
      { ...inner, id: 'groups1', parentID: 'job1', position: 1, quota: 60, percentage: 50 },
      { ...inner, id: 'students1', parentID: 'job1', position: 0, quota: 40, percentage: 0 },
      { ...inner, id: 'other1', parentID: 'removed1', position: 0, quota: 50, percentage: 0 }, // its parent is gone
    ];

    // check
    chai.expect(JobsUtils.getAnswerWithInnerJobs(job, innerJobs)).to.deep.equal({
      id: 'job1',
      percentage: 33.33,
      innerJobs: [
        { id: 'students1', quota: 40, percentage: 0 },
        {
          id: 'groups1',
          quota: 60,
          percentage: 50,
          innerJobs: [
            { id: 'names1', quota: 50, percentage: 100 },
            { id: 'members1', quota: 50, percentage: 0 },
          ],
        },
      ],
    });

    // case: only some fields were read; the object is not changed
    chai.expect(JobsUtils.getAnswer({ id: 'job1', state: 'started' })).to.deep.equal({ id: 'job1', state: 'started' });
    chai.expect(job).to.have.property('expiresAt');
  }).timeout(10000);
});
