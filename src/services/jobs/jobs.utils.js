/**
 * Jobs utils: the rules of the jobs, without the database: their states, their percentages, their texts, and the inner
 * jobs inside their parents
 *
 * the examples are about the job of jobs.service.js:
 *   resync
 *     students (quota 40)
 *     groups   (quota 60)
 *       names    (quota 50, so 30 of the job)
 *       members  (quota 50, so 30 of the job)
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const TranslationsUtils = require('../../core/utils/translations.utils.js');

const JobsConstants = require('./jobs.constants.js');

const { State, NotEndedStates } = JobsConstants;

const Private = {
  // the fields that are only for the service, not in its answers
  HiddenFields: {
    _id: 0,
    expiresAt: 0,
    jobID: 0,
    parentID: 0,
    position: 0,
    hasInnerJobs: 0,
    jobQuota: 0,
  },
};

const Public = {
  /**
   * if a job (or an inner job) with this state has ended
   */
  isEnded: (state) => !NotEndedStates.includes(state),

  /**
   * the state of a parent from the states of its inner jobs: it ends when all of them ended
   * example: ['success', 'inprogress'] -> null (not ended); ['success', 'success'] -> 'success';
   *   ['success', 'cancelled'] -> 'cancelled'; ['cancelled', 'failed'] -> 'failed' (failed is stronger)
   */
  getEndState: (states) => {
    if (states.some((state) => !Public.isEnded(state))) {
      return null;
    }
    if (states.includes(State.Failed)) {
      return State.Failed;
    }
    // no inner jobs at all (they were removed): nothing succeeded
    if (states.includes(State.Cancelled) || !states.length) {
      return State.Cancelled;
    }
    return State.Success;
  },

  /**
   * a change of an inner job, with the state and the percentage that go together
   * example: { percentage: 60 } -> { state: 'inprogress', percentage: 60 }
   * example: { state: 'success' } -> { state: 'success', percentage: 100 }
   * example: { state: 'started', percentage: 5 } -> { state: 'inprogress', percentage: 5 } (more than started)
   * example: { messageID: 'jobs.resync.names' } -> the same (only the message changes)
   */
  getInnerJobChange: (objInfo) => {
    const { state, percentage } = objInfo;
    if (state === State.Success) {
      return { ...objInfo, percentage: 100 };
    }
    if (percentage !== undefined && (!state || state === State.Started)) {
      return { ...objInfo, state: State.InProgress };
    }
    return objInfo;
  },

  /**
   * add the translations of what is shown: the state, the title and the message (with the params of the same change);
   * a title or a message that is not in src/translations is shown as it is
   * example: { state: 'inprogress', messageID: 'jobs.resync.names', params: { done: 5 } } ->
   *   { ..., '_lang_en.state': 'In progress', '_lang_en.message': '5 names checked', '_lang_ro.state': ... }
   */
  translate: (objInfo, _ctx) => {
    const translations = {
      state: TranslationsUtils.string(objInfo.state, _ctx),
      title: TranslationsUtils.string(objInfo.titleID, _ctx, objInfo.params),
      message: TranslationsUtils.string(objInfo.messageID, _ctx, objInfo.params),
    };
    return TranslationsUtils.addTranslations(objInfo, translations, _ctx);
  },

  /**
   * the inner jobs of a parent as they are saved, each one followed by its own inner jobs; without a quota they share
   * the parent equally
   * parent: { id, jobQuota } the part of the job that the parent is (100: the job itself)
   * example: resync ({ id: 'resync', jobQuota: 100 }) ->
   *   students { parentID: 'resync', quota: 40, jobQuota: 40 }, groups { parentID: 'resync', quota: 60, jobQuota: 60 },
   *   names { parentID: 'groups', quota: 50, jobQuota: 30 }, members { parentID: 'groups', quota: 50, jobQuota: 30 }
   */
  getInnerJobsToPost: (jobID, parent, innerJobs) => {
    return innerJobs.flatMap((innerJob, position) => {
      const { innerJobs: nextInnerJobs = [], ...info } = innerJob;
      const quota = innerJob.quota ?? 100 / innerJobs.length;
      const innerJobToPost = {
        ...info,
        id: CommonUtils.uuidc(),
        type: JobsConstants.InnerJobType,
        jobID,
        parentID: parent.id,
        position, // the order among the inner jobs of the parent
        hasInnerJobs: nextInnerJobs.length > 0,
        quota, // the part of its parent, in percents
        jobQuota: (parent.jobQuota * quota) / 100, // the part of the whole job, in percents
        state: State.NotStarted,
        percentage: 0,
      };
      const nextToPost = Public.getInnerJobsToPost(jobID, innerJobToPost, nextInnerJobs);
      return [innerJobToPost, ...nextToPost];
    });
  },

  /**
   * a job or an inner job as it is answered: without the fields of the service, its percentage with two decimals (the
   * sum of many parts is not exact)
   * example: { id: 'groups', jobID: 'resync', percentage: 33.333333333333336 } -> { id: 'groups', percentage: 33.33 }
   */
  getAnswer: (job) => {
    const answer = CommonUtils.applyProjection({ ...job }, Private.HiddenFields);
    if (answer.percentage !== undefined) {
      answer.percentage = Math.round(answer.percentage * 100) / 100;
    }
    return answer;
  },

  /**
   * a job as it is answered, with its inner jobs in it
   * innerJobs: all the inner jobs of the job, of both levels, in any order
   * example: resync, [names, groups, members, students] ->
   *   { ...resync, innerJobs: [students, { ...groups, innerJobs: [names, members] }] }
   */
  getAnswerWithInnerJobs: (job, innerJobs) => {
    const sortedInnerJobs = [...innerJobs].sort((a, b) => a.position - b.position);

    // the answers by id: { resync, students, groups, names, members }
    const answers = new Map([[job.id, Public.getAnswer(job)]]);
    for (const innerJob of sortedInnerJobs) {
      answers.set(innerJob.id, Public.getAnswer(innerJob));
    }

    // each inner job in its parent (the database may have removed the parent just before, when the job expires)
    for (const innerJob of sortedInnerJobs) {
      const parent = answers.get(innerJob.parentID);
      if (parent) {
        parent.innerJobs ??= [];
        parent.innerJobs.push(answers.get(innerJob.id));
      }
    }
    return answers.get(job.id);
  },
};

module.exports = { ...Public };
