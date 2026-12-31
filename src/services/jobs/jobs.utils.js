/**
 * Jobs utils: the rules of the jobs, without the database: their states, their percentages, their texts, and the inner
 * jobs inside their parents
 *
 * the examples are about the job of jobs.service.js:
 *   resync
 *     students (parentQuota 40)
 *     groups   (parentQuota 60)
 *       names    (parentQuota 50)
 *       members  (parentQuota 50)
 */
const CommonUtils = require('../../core/utils/common.utils.js');
const TranslationsUtils = require('../../core/utils/translations.utils.js');

const EventsRest = require('../rest/events.rest.js');
const JobsConstants = require('./jobs.constants.js');

const { State, NotEndedStates } = JobsConstants;

const Private = {
  // the projection of a job and of an inner job: without the fields that are only for the service
  Projection: {
    _id: 0,
    expiresAt: 0,
    jobID: 0,
    parentID: 0,
    position: 0,
    hasInnerJobs: 0,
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
   * the change of a parent, from all its inner jobs as they are now: its percentage is their average, each one with its
   * parentQuota; its state is their end (getEndState), or in progress once one of them started
   * innerJobs: [{ state, percentage, parentQuota }]
   * example: the first one is in progress, the second one is not started
   *   innerJobs: [
   *     { state: 'inprogress', percentage: 60, parentQuota: 50 },
   *     { state: 'notstarted', percentage: 0, parentQuota: 50 },
   *   ]
   *   returns { state: 'inprogress', percentage: 30 }
   * example: none of them started
   *   returns { percentage: 0 } (the state stays)
   * example: all of them succeeded
   *   returns { state: 'success', percentage: 100 } (exactly 100)
   */
  getParentChange: (innerJobs) => {
    const states = innerJobs.map((innerJob) => innerJob.state);
    const endState = Public.getEndState(states);
    if (endState === State.Success) {
      return { state: endState, percentage: 100 };
    }

    // the average: names 60 * 50 + members 0 * 50 = 3000, their quotas are 100 -> 30
    let sum = 0;
    let quotas = 0;
    for (const { percentage, parentQuota } of innerJobs) {
      sum += percentage * parentQuota;
      quotas += parentQuota;
    }

    const percentage = quotas ? sum / quotas : 0;

    if (endState) {
      return { state: endState, percentage };
    }

    const isStarted = states.some((state) => state !== State.NotStarted);
    return isStarted ? { state: State.InProgress, percentage } : { percentage };
  },

  /**
   * the status of the answer when a job (or an inner job) that has ended is changed
   * state: its end, newState: the state of the change (none: only its texts)
   * - 200: there is nothing to change: the same end again (its first answer was lost), or a progress after a success
   * - 410: it was cancelled; only this one tells the caller to stop its work
   * - 409: a conflict: another end, or a change after its end
   * example: ('success', 'success') -> 200; ('success', 'inprogress') -> 200; ('cancelled', 'inprogress') -> 410;
   *   ('success', 'cancelled') -> 409; ('failed', 'inprogress') -> 409
   */
  getEndedStatus: (state, newState) => {
    if (newState === state) {
      return 200;
    }
    if (state === State.Cancelled) {
      return 410;
    }

    const isProgress = newState === State.Started || newState === State.InProgress;
    return state === State.Success && isProgress ? 200 : 409;
  },

  /**
   * a change of an inner job, with the state and the percentage that go together
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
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
   * the user who creates a job, as the user of an event: the logged-in user of the request, or anonymous (a public form),
   * otherwise the system (the start and the regular tasks have the other names of EventsConstants.NoLoginUsers)
   * example: { userID: 'user1', username: 'jane.smith@testdomain.test' } -> { id: 'user1', username: 'jane.smith@...' }
   * example: { userID: 'anonymous', username: 'anonymous' } -> { id: 'anonymous', username: 'anonymous' }
   * example: { userID: 'setup', username: 'setup' } or no user -> { id: 'system', username: 'system' }
   */
  getUser: (_ctx) => {
    const { NoLoginUsers } = EventsRest.Constants;
    const isLoggedIn = !!_ctx.userID && !Object.values(NoLoginUsers).includes(_ctx.userID);
    const isAnonymous = _ctx.userID === NoLoginUsers.Anonymous;
    if (!isLoggedIn && !isAnonymous) {
      return { id: JobsConstants.SystemUser, username: JobsConstants.SystemUser };
    }

    return { id: _ctx.userID, username: _ctx.username };
  },

  /**
   * add the translations of what is shown: the state, the title and the message (with the params of the same change);
   * a title or a message that is not in src/translations is shown as it is
   * objInfo: { state?, percentage?, titleID?, messageID?, params? }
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
   * the inner jobs of a parent as they are saved, each one followed by its own inner jobs; without a
   * parentQuota they share the parent equally
   * parentID: the id of the job, or of the inner job that has them
   * example: resync -> students { parentID: 'resync', parentQuota: 40 }, groups { parentID: 'resync', parentQuota: 60 },
   *   names { parentID: 'groups', parentQuota: 50 }, members { parentID: 'groups', parentQuota: 50 }
   */
  getInnerJobsToPost: (jobID, parentID, innerJobs) => {
    return innerJobs.flatMap((innerJob, position) => {
      const { innerJobs: nextInnerJobs = [], ...info } = innerJob;
      const parentQuota = innerJob.parentQuota ?? 100 / innerJobs.length;
      const innerJobToPost = {
        ...info,
        id: CommonUtils.uuidc(),
        type: JobsConstants.InnerJobType,
        jobID,
        parentID,
        position, // the order among the inner jobs of the parent
        hasInnerJobs: nextInnerJobs.length > 0,
        parentQuota, // the part of its parent that it is, in percents
        state: State.NotStarted,
        percentage: 0,
      };
      const nextToPost = Public.getInnerJobsToPost(jobID, innerJobToPost.id, nextInnerJobs);
      return [innerJobToPost, ...nextToPost];
    });
  },

  /**
   * a projected job or inner job, as it is returned: without the fields of the service, its percentage with two decimals
   * (an average is not exact)
   * example: { id: 'groups', jobID: 'resync', percentage: 33.333333333333336 } -> { id: 'groups', percentage: 33.33 }
   */
  getProjectedJob: (job) => {
    const projectedJob = CommonUtils.applyProjection({ ...job }, Private.Projection);
    if (projectedJob.percentage !== undefined) {
      projectedJob.percentage = Math.round(projectedJob.percentage * 100) / 100;
    }

    return projectedJob;
  },

  /**
   * a projected job, as it is returned, with its projected inner jobs in it
   * innerJobs: all the inner jobs of the job, of both levels, in any order
   * example: resync, [names, groups, members, students] ->
   *   { ...resync, innerJobs: [students, { ...groups, innerJobs: [names, members] }] }
   */
  getProjectedJobWithInnerJobs: (job, innerJobs) => {
    const sortedInnerJobs = [...innerJobs].sort((a, b) => a.position - b.position);

    // the projected ones by id: { resync, students, groups, names, members }
    const projectedJobs = new Map([[job.id, Public.getProjectedJob(job)]]);
    for (const innerJob of sortedInnerJobs) {
      projectedJobs.set(innerJob.id, Public.getProjectedJob(innerJob));
    }

    // each inner job in its parent (the database may have removed the parent just before, when the job expires)
    for (const innerJob of sortedInnerJobs) {
      const parent = projectedJobs.get(innerJob.parentID);
      if (parent) {
        parent.innerJobs ??= [];
        parent.innerJobs.push(projectedJobs.get(innerJob.id));
      }
    }

    return projectedJobs.get(job.id);
  },
};

module.exports = { ...Public };
