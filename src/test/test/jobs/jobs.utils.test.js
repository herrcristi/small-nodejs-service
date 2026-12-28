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
   * the user who creates a job: the logged-in user, anonymous for a public form, or the system for the other calls made
   * without a login
   */
  it('should get the user who creates a job', async () => {
    const system = { id: 'system', username: 'system' };
    const cases = [
      { userID: 'user1', username: 'jane.smith@testdomain.test', user: ['user1', 'jane.smith@testdomain.test'] },
      { userID: 'anonymous', username: 'anonymous', user: ['anonymous', 'anonymous'] }, // a public form
      { userID: 'setup', username: 'setup', user: ['system', 'system'] }, // the start
      { userID: 'cleanup pending', username: 'cleanup pending', user: ['system', 'system'] }, // a regular task
    ];
    for (const { userID, username, user } of cases) {
      const [id, name] = user;
      chai.expect(JobsUtils.getUser({ ..._ctx, userID, username })).to.deep.equal({ id, username: name });
    }
    chai.expect(JobsUtils.getUser(_ctx)).to.deep.equal(system);
  }).timeout(10000);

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
   * a parent is set from its inner jobs: the average of their percentages, each one with its parentQuota; in progress once
   * one of them started; a success is exactly 100
   */
  it('should get the change of a parent from its inner jobs', async () => {
    const cases = [
      {
        innerJobs: [
          ['notstarted', 0, 40],
          ['notstarted', 0, 60],
        ],
        change: { percentage: 0 },
      },
      {
        innerJobs: [
          ['started', 0, 40],
          ['notstarted', 0, 60],
        ],
        change: { state: 'inprogress', percentage: 0 },
      },
      {
        innerJobs: [
          ['notstarted', 0, 40],
          ['inprogress', 30, 60],
        ],
        change: { state: 'inprogress', percentage: 18 },
      },
      {
        innerJobs: [
          ['success', 100, 40],
          ['notstarted', 0, 60],
        ],
        change: { state: 'inprogress', percentage: 40 },
      },
      {
        innerJobs: [
          ['success', 100, 40],
          ['failed', 50, 60],
        ],
        change: { state: 'failed', percentage: 70 },
      },
      {
        innerJobs: [
          ['cancelled', 10, 40],
          ['success', 100, 60],
        ],
        change: { state: 'cancelled', percentage: 64 },
      },
      // quotas that are not exactly 100 in all: still an average
      { innerJobs: Array(3).fill(['success', 100, 33.33]), change: { state: 'success', percentage: 100 } },
      { innerJobs: Array(4).fill(['inprogress', 50, 25.1]), change: { state: 'inprogress', percentage: 50 } },
      // no inner jobs left
      { innerJobs: [], change: { state: 'cancelled', percentage: 0 } },
    ];
    for (const { innerJobs, change } of cases) {
      const objs = innerJobs.map(([state, percentage, parentQuota]) => ({ state, percentage, parentQuota }));
      chai.expect(JobsUtils.getParentChange(objs), JSON.stringify(innerJobs)).to.deep.equal(change);
    }
  }).timeout(10000);

  /**
   * a change after the end: only a cancelled job answers 410 (its caller stops); the same end, or a progress after a
   * success, changes nothing (200); anything else is a conflict (409)
   */
  it('should get the status of a change after the end', async () => {
    const cases = [
      { state: 'success', changes: { success: 200, inprogress: 200, started: 200, failed: 409, cancelled: 409 } },
      { state: 'cancelled', changes: { cancelled: 200, inprogress: 410, started: 410, success: 410, failed: 410 } },
      { state: 'failed', changes: { failed: 200, inprogress: 409, started: 409, success: 409, cancelled: 409 } },
    ];
    for (const { state, changes } of cases) {
      for (const [newState, status] of Object.entries(changes)) {
        chai.expect(JobsUtils.getEndedStatus(state, newState), `${state} ${newState}`).to.equal(status);
      }
    }

    // only its texts
    const statuses = ['success', 'cancelled', 'failed'].map((state) => JobsUtils.getEndedStatus(state, undefined));
    chai.expect(statuses).to.deep.equal([409, 410, 409]);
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
   * the inner jobs of both levels as they are saved: each one with its part of its parent; without a
   * parentQuota they share the parent equally
   */
  it('should get the inner jobs to post', async () => {
    const groups = { titleID: 'groups', parentQuota: 60, innerJobs: [{ titleID: 'names' }, { titleID: 'members' }] };
    const innerJobs = [{ titleID: 'students', parentQuota: 40 }, groups];

    // call
    const res = JobsUtils.getInnerJobsToPost('job1', 'job1', innerJobs);

    // check
    const groupsID = res[1].id;
    chai.expect(res.map((o) => [o.titleID, o.parentID, o.position, o.parentQuota, o.hasInnerJobs])).to.deep.equal([
      ['students', 'job1', 0, 40, false],
      ['groups', 'job1', 1, 60, true],
      ['names', groupsID, 0, 50, false],
      ['members', groupsID, 1, 50, false],
    ]);
    for (const innerJob of res) {
      chai.expect(innerJob).to.include({ jobID: 'job1', type: 'inner-job', state: 'notstarted', percentage: 0 });
      chai.expect(innerJob).to.not.have.property('innerJobs');
    }

    // case: the only one is all of its parent
    const [only] = JobsUtils.getInnerJobsToPost('job1', 'job1', [{ titleID: 'students' }]);
    chai.expect(only.parentQuota).to.equal(100);
  }).timeout(10000);

  /**
   * a projected job, as it is returned: its inner jobs in it, in their order, without the fields of the service
   */
  it('should get a projected job with its inner jobs', async () => {
    const inner = { jobID: 'job1', expiresAt: new Date(), hasInnerJobs: false };
    const job = { _id: 'x', id: 'job1', percentage: 33.333333333333336, expiresAt: new Date() };
    const innerJobs = [
      { ...inner, id: 'members1', parentID: 'groups1', position: 1, parentQuota: 50, percentage: 0 },
      { ...inner, id: 'names1', parentID: 'groups1', position: 0, parentQuota: 50, percentage: 100.00000000000001 },
      { ...inner, id: 'groups1', parentID: 'job1', position: 1, parentQuota: 60, percentage: 50 },
      { ...inner, id: 'students1', parentID: 'job1', position: 0, parentQuota: 40, percentage: 0 },
      { ...inner, id: 'other1', parentID: 'removed1', position: 0, parentQuota: 50, percentage: 0 }, // its parent is gone
    ];

    // check
    chai.expect(JobsUtils.getProjectedJobWithInnerJobs(job, innerJobs)).to.deep.equal({
      id: 'job1',
      percentage: 33.33,
      innerJobs: [
        { id: 'students1', parentQuota: 40, percentage: 0 },
        {
          id: 'groups1',
          parentQuota: 60,
          percentage: 50,
          innerJobs: [
            { id: 'names1', parentQuota: 50, percentage: 100 },
            { id: 'members1', parentQuota: 50, percentage: 0 },
          ],
        },
      ],
    });

    // case: only some fields were read; the object is not changed
    chai
      .expect(JobsUtils.getProjectedJob({ id: 'job1', state: 'started' }))
      .to.deep.equal({ id: 'job1', state: 'started' });
    chai.expect(job).to.have.property('expiresAt');
  }).timeout(10000);
});
