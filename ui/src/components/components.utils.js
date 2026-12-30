/**
 * component utils
 */
import { reactive, ref, watch, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import Api from '../api/api.js';

// the statuses of a failed request that have their own text (error.status.<status>); the others use the text of
// their class (400 or 500)
const ErrorStatuses = new Set([400, 401, 403, 404, 409, 415, 429, 500, 503]);

// the letters that a search finds with and without their diacritics (Romanian: a ă â, i î, s ș ş, t ț ţ; ş and ţ are
// the older forms with a cedilla), by the letter without them
const DiacriticsLetters = { a: 'aăâ', i: 'iî', s: 'sșş', t: 'tțţ' };

// the characters that have a meaning in a regular expression (and the / around it): a search finds them as they are
const RegExpCharacters = /[.*+?^${}()|[\]\\/]/g;

// the states of a job that did not end (JobsConstants.NotEndedStates of the server)
const JobNotEndedStates = new Set(['notstarted', 'started', 'inprogress']);

const Utils = {
  /**
   * a spinner or a loader is shown only when a call takes longer than this (ms): a fast call shows nothing
   */
  LoadingDelay: 300,

  /**
   * one call at a time (a save, an invite, a login): while it is in progress a second click (or Enter) sends nothing,
   * and its button is disabled; the spinner (loading) is shown only after LoadingDelay
   * a dialog closes when its call starts: the call is shown on the button that opened the dialog (the + of a table,
   * the edit of a row: itemID), and the snackbar tells the result
   * returns a reactive { inProgress, loading, itemID, run }: run(fn, itemID?) calls fn only when no call is in progress
   * (it returns the result of fn, or undefined for an ignored click); itemID is the row the call is for (null: an add)
   */
  useSingleCall: () => {
    const call = reactive({ inProgress: false, loading: false, itemID: null });

    call.run = async (fn, itemID = null) => {
      // a call is in progress: the click is ignored
      if (call.inProgress) {
        return undefined;
      }

      call.inProgress = true;
      call.itemID = itemID;
      const timeoutID = setTimeout(() => {
        call.loading = true;
      }, Utils.LoadingDelay);

      try {
        return await fn();
      } finally {
        clearTimeout(timeoutID);
        call.inProgress = false;
        call.loading = false;
        call.itemID = null;
      }
    };

    return call;
  },

  /**
   * one call at a time per row (a delete): a second call for a row whose call is in progress sends nothing, the other
   * rows are not blocked; the button of the row is disabled, with a spinner after LoadingDelay
   * returns a reactive { isInProgress(itemID), isLoading(itemID), run(itemID, fn) }
   */
  useItemCalls: () => {
    const calls = reactive({ inProgress: new Set(), loading: new Set() });

    calls.isInProgress = (itemID) => calls.inProgress.has(itemID);
    calls.isLoading = (itemID) => calls.loading.has(itemID);

    calls.run = async (itemID, fn) => {
      // a call is in progress for this row: ignored
      if (calls.inProgress.has(itemID)) {
        return undefined;
      }

      calls.inProgress.add(itemID);
      const timeoutID = setTimeout(() => {
        calls.loading.add(itemID);
      }, Utils.LoadingDelay);

      try {
        return await fn();
      } finally {
        clearTimeout(timeoutID);
        calls.inProgress.delete(itemID);
        calls.loading.delete(itemID);
      }
    };

    return calls;
  },

  /**
   * the agreements (the end user license agreement, the terms and conditions, the privacy policy), in the language of
   * the UI: read when the component is mounted and again when the language changes (the request has the language)
   * returns { agreements: [ { name, version, date, title } ], error, load } (the text of one: Api.getAgreement)
   */
  useAgreements: () => {
    const { locale } = useI18n();
    const agreements = ref([]);
    const error = ref(false);
    const latestCall = Utils.useLatestCall(); // a late answer (the previous language) is dropped

    async function load() {
      const number = latestCall.next();
      try {
        const response = await Api.getAgreements();
        if (latestCall.isLatest(number)) {
          agreements.value = response.data?.data || [];
          error.value = false;
        }
      } catch (e) {
        console.error('The agreements could not be loaded', e);
        if (latestCall.isLatest(number)) {
          error.value = true;
        }
      }
    }

    onMounted(load);
    watch(locale, load);

    return { agreements, error, load };
  },

  /**
   * the latest call of a component (a list, the details of an item): an answer that arrives after a newer call was
   * sent is dropped, so a late answer never replaces a newer one (the rows of an older filter, another item)
   * returns { next, getLatest, isLatest }: next() before the call gives its number, isLatest(number) after the answer;
   *   getLatest() gives the number of the latest call, for a call that does not replace it (the refresh of some rows)
   */
  useLatestCall: () => {
    let last = 0;

    const next = () => {
      last += 1;
      return last;
    };
    const getLatest = () => last;
    const isLatest = (number) => number === last;

    return { next, getLatest, isLatest };
  },

  /**
   * the page to open after the login or the school selection (the next of the address, as the router gives it): only a
   * path of the application; anything else opens the home page (another site, a text that is not a path)
   * '/students?limit=20' -> '/students?limit=20'; '%2Fstudents' -> '/students'
   * '//evil.test', '/\\evil.test', 'https://evil.test', '%E0' (not decoded) -> '/'
   */
  getSafeNext: (next) => {
    try {
      const path = decodeURIComponent(`${next ?? ''}`);
      // a path that starts with one '/', not '//' or '/\' (the browsers read both as another site)
      return /^\/(?![/\\])/.test(path) ? path : '/';
    } catch {
      return '/';
    }
  },

  /**
   * the text of a failed request, for people
   * - a refused request (400): the reason the server gives (detail), after the text of the status
   * - a conflict (409): only the reason, which says what does not match ('The current password is not correct', 'The
   *   email is already used'): the text of the status would not fit every conflict
   * - other statuses: a text for the status, in the language of the UI (the server sends only a generic message for
   *   them, so it does not tell if an account exists, and never the cause of a server error)
   * - no answer: the server can not be reached; an error that is not of a request: its message
   */
  getErrorText: (e, t) => {
    const response = e?.response;
    if (!response) {
      if (e?.request) {
        return t('error.network');
      }

      return e?.message || `${e}`;
    }

    // the text of the status (its own, or the one of its class)
    let status = response.status >= 500 ? 500 : 400;
    if (ErrorStatuses.has(response.status)) {
      status = response.status;
    }

    const statusText = t(`error.status.${status}`);

    // the reason of a refused request (of a conflict: only the reason)
    const detail = response.data?.detail;
    if (typeof detail === 'string' && detail) {
      return status === 409 ? detail : `${statusText}: ${detail}`;
    }

    return statusText;
  },

  /**
   * fields titles
   * map user.name -> name
   */

  fieldsTitlesMap: {
    name: 'name',
    'user.name': 'name',
    'user.username': 'name',
    status: 'status',
    '_lang_en.status': 'status',
    'user.status': 'status',
    '_lang_en.user.status': 'status',
    email: 'email',
    'user.email': 'email',
    description: 'description',
    credits: 'credits',
    required: 'required',
    address: 'address',
    severity: 'severity',
    'target.name': 'target',
    message: 'message',
    '_lang_end.message': 'message',
    title: 'title',
    jobType: 'type',
    state: 'state',
    percentage: 'progress',
    timestamp: 'timestamp',
    createdTimestamp: 'timestamp',
    class: 'class',
    'class.name': 'class',
    details: 'details',
    frequency: 'frequency',
    'location.name': 'name',
    'location.address': 'address',
  },

  /**
   * headers as each value
   * options: { actions?, details? }
   *  { title, key?, value?, sortable?, width? }
   */
  getHeaders: (fields, sortFields, options, t) => {
    const h = [];

    // details
    if (options?.details) {
      h.push({ title: '', key: 'details', value: 'details', sortable: false });
    }

    const sortFildsSet = new Set(sortFields);

    for (const field of fields) {
      const title = Utils.fieldsTitlesMap[field];
      if (!title) {
        continue;
      }

      if (sortFildsSet.has(field)) {
        h.push({ title: t(title), key: field });
      } else {
        h.push({ title: t(title), value: field });
      }
    }

    // actions
    if (options?.actions) {
      h.push({ width: 100, title: t('actions'), key: 'actions', value: 'actions', sortable: false });
    }

    // x-small width
    const xsmallWidthFields = new Set(['status', 'actions', 'details']);
    for (const hitem of h) {
      if (
        xsmallWidthFields.has(Utils.fieldsTitlesMap[hitem.key]) ||
        xsmallWidthFields.has(Utils.fieldsTitlesMap[hitem.value])
      ) {
        hitem.width = 50;
      }
    }

    // small width
    const smallWidthFields = new Set(['credits', 'required', 'severity', 'type', 'state', 'progress']);
    for (const hitem of h) {
      if (
        smallWidthFields.has(Utils.fieldsTitlesMap[hitem.key]) ||
        smallWidthFields.has(Utils.fieldsTitlesMap[hitem.value])
      ) {
        hitem.width = 100;
      }
    }

    // a time is on two rows (base.timestamp.vue); the title of a job, with its message, has more than half of the table
    for (const hitem of h) {
      const field = hitem.key || hitem.value;
      if (field === 'createdTimestamp') {
        hitem.width = 100;
      }
      if (field === 'title') {
        hitem.width = '60%';
      }
    }

    return h;
  },

  /**
   * a text translated by the server (the _lang_<language> translations of a record), in the language of the UI,
   * then in English, then the value itself
   * path: the field ('message', 'user.status')
   */
  getServerText: (item, path, locale) => {
    const read = (obj) => path.split('.').reduce((value, key) => value?.[key], obj);

    const localText = read(item?.[`_lang_${locale}`]);
    if (localText !== undefined && localText !== null) {
      return localText;
    }

    const englishText = read(item?._lang_en);
    if (englishText !== undefined && englishText !== null) {
      return englishText;
    }

    return read(item);
  },

  /**
   * the server languages to read with a projection: the language of the UI and English (the fallback)
   */
  getServerLanguages: (locale) => {
    const languages = new Set(['_lang_en', `_lang_${locale}`]);
    return [...languages].join(',');
  },

  /**
   * text for a status in the language of the UI (the same translations as the edit dialogs)
   * the label translated by the server is used only for a status the UI does not know
   * path: the field of the status ('status', 'user.status')
   */
  getStatusText: (item, path, t, te, locale) => {
    const status = path.split('.').reduce((value, key) => value?.[key], item);
    if (status && te(status)) {
      return t(status);
    }

    return Utils.getServerText(item, path, locale);
  },

  /**
   * color for status
   */
  getStatusColor: (status) => {
    switch (status) {
      case 'pending':
        return 'none';

      case 'active':
        return 'green';

      case 'disabled':
        return 'grey';

      case 'deleted':
      case 'removed':
        return 'grey';

      default:
        return 'grey'; // for any other values
    }
  },

  /**
   * color for required
   */
  getRequiredColor: (required) => {
    switch (required) {
      case 'required':
        return 'indigo';

      case 'optional':
      default:
        return 'grey';
    }
  },

  /**
   * color for severity
   */
  getSeverityColor: (severity) => {
    switch (severity) {
      case 'critical':
        return 'red';

      case 'warning':
        return 'orange';

      case 'info':
        return 'green';

      default:
        return 'grey';
    }
  },

  /**
   * if a job (or an inner job) with this state has ended
   */
  isJobEnded: (state) => !JobNotEndedStates.has(state),

  /**
   * color for the state of a job
   */
  getJobStateColor: (state) => {
    switch (state) {
      case 'success':
        return 'green';

      case 'failed':
        return 'red';

      case 'started':
      case 'inprogress':
        return 'blue';

      case 'notstarted':
      case 'cancelled':
      default:
        return 'grey';
    }
  },

  /**
   * text for the type of a job (jobType: the kind of work, given by its caller), in the language of the UI: the
   * translation job.type.<type>, otherwise the type itself; a type that needs its own display (its params) is formatted by
   * its type too
   */
  getJobTypeText: (jobType, t, te) => {
    const key = `job.type.${jobType}`;
    return te(key) ? t(key) : jobType;
  },

  /**
   * text for the user who created a job: its username, or a translation job.user.<id> when nobody was logged in: the
   * system (the start, a regular task), anonymous (a public form)
   * user: { id, username } (none: not loaded yet, or a job created before the jobs had a user)
   */
  getJobUserText: (user, t, te) => {
    const key = `job.user.${user?.id}`;
    return te(key) ? t(key) : user?.username;
  },

  /**
   * a time on two rows, the date and the time, without the milliseconds
   * example: '2026-12-28T16:16:43.087Z' -> { date: '2026-12-28', time: '16:16:43Z' }
   */
  getTimestampRows: (timestamp) => {
    const [date, time = ''] = (timestamp || '').split('T');
    return { date, time: time.replace(/\.\d+/, '') };
  },

  /**
   * a letter without its diacritics, in lower case (ă -> a, Ș -> s): its Unicode decomposition without the marks
   */
  getBaseLetter: (letter) => {
    return letter
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  },

  /**
   * a text to compare in a search: without its diacritics, in upper case (Știință -> STIINTA)
   */
  getSearchText: (text) => {
    return `${text}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleUpperCase();
  },

  /**
   * the regular expression of a search, for the lists of the server: the text is found as it is (c++ is not a
   * pattern), and a letter is found with and without its diacritics (a: a ă â, in both cases)
   */
  getSearchPattern: (text) => {
    let pattern = '';
    const normalizedText = `${text}`.normalize('NFC');
    for (const character of normalizedText) {
      const letters = DiacriticsLetters[Utils.getBaseLetter(character)];
      if (letters) {
        pattern += `[${letters}${letters.toUpperCase()}]`;
        continue;
      }

      pattern += character.replace(RegExpCharacters, '\\$&');
    }

    return pattern;
  },

  /**
   * a translated field of a search (_lang.status, _lang.user.status): it is searched in the text shown, in the language
   * of the UI (see getSearchFields, findValue)
   */
  TranslatedField: '_lang.',

  /**
   * the fields of a table that the user sees: without the ones that the server does not send to its roles, like the emails
   * of the students for a student
   * place: students, professors, or the people inside an object (groups.students); rolesPermissions: { hideFields }
   */
  getShownFields: (fields, place, rolesPermissions) => {
    return fields.filter((field) => !rolesPermissions?.hideFields?.[place]?.includes(field));
  },

  /**
   * the fields of a search of the server: a translated field (_lang.user.status) is searched in the text the server
   * translated in the language of the UI (_lang_ro.user.status), the one shown; the requests carry the same language
   * (x-lang), the server accepts only it
   */
  getSearchFields: (filterFields, locale) => {
    return filterFields.map((field) =>
      field.startsWith(Utils.TranslatedField) ? `_lang_${locale}.${field.slice(Utils.TranslatedField.length)}` : field
    );
  },

  /**
   * custom filter = search for a query in each field of item, without case and without diacritics
   * a translated field (_lang.status) is searched in the text shown: getShownText(item, 'status')
   */
  findValue: (filterFields, value, query, item, getShownText) => {
    let q = query == null ? null : Utils.getSearchText(query);
    if (q == null) {
      return false;
    }

    for (const field of filterFields || []) {
      const isTranslated = field.startsWith(Utils.TranslatedField);
      const path = isTranslated ? field.slice(Utils.TranslatedField.length) : field;
      let value = isTranslated
        ? getShownText(item?.raw, path)
        : path.split('.').reduce((fieldValue, key) => fieldValue?.[key], item?.raw);

      value = value == null ? value : Utils.getSearchText(value);
      if (value && value.indexOf(q) !== -1) {
        return true;
      }
    }

    return false;
  },

  /**
   * edit utils
   */
  Edit: {
    /**
     * frequency options
     */
    frequencyItems: (t) => {
      // base items
      // when adding add pending too
      let items = [
        { title: t('once'), value: 'once' },
        { title: t('weekly'), value: 'weekly' },
        { title: t('biweekly'), value: 'biWeekly' },
        { title: t('monthly'), value: 'monthly' },
      ];

      return items;
    },

    /**
     * frequency dates 1-31
     */
    frequencyDates: (t) => {
      const dates = [];
      for (let d = 1; d <= 31; d++) {
        const title = d.toString();
        const value = d.toString();
        dates.push({ title, value });
      }

      return dates;
    },

    /**
     * frequency days Monday-Sunday
     */
    frequencyDays: (t) => {
      return [
        { title: t('monday'), value: '1' },
        { title: t('tuesday'), value: '2' },
        { title: t('wednesday'), value: '3' },
        { title: t('thursday'), value: '4' },
        { title: t('friday'), value: '5' },
        { title: t('saturday'), value: '6' },
        { title: t('sunday'), value: '0' },
      ];
    },

    /**
     * frequency hours 00:00 - 23:45 each 15 minutes
     */
    frequencyHours: (t, minutesStep = 15) => {
      const hours = [];
      for (let h = 0; h < 24; h++) {
        for (let m = 0; m < 60; m += minutesStep) {
          const title = `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
          const value = title;
          hours.push({ title, value });
        }
      }

      return hours;
    },

    /**
     * status items for the select
     * options: { skipPending? }
     */
    statusItems: (t, options = null) => {
      // base items
      // when adding add pending too
      let items = [];

      if (!options?.skipPending) {
        items.push({ title: t('pending'), value: 'pending' });
      }

      items = [
        ...items,
        { title: t('active'), value: 'active' },
        { title: t('disabled'), value: 'disabled', disabled: false },
      ];

      return items;
    },

    /**
     * required items for the select
     */
    requiredItems: (t) => {
      return [
        { title: t('required'), value: 'required' },
        { title: t('optional'), value: 'optional' },
      ];
    },

    /**
     * rules
     */
    Rules: {
      name: (v, t) => (!!v && v.toString().trim().length > 0) || t('name.required'),
      status: (v, t) => !!v || t('required'),
      emailReq: (v, t) => (!!v && v.toString().trim().length > 0) || t('email.required'),
      emailValid: (v, t) => {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!v) {
          return t('email.invalid');
        }

        const value = v.toString().trim();

        return emailRegex.test(value) || t('email.invalid');
      },
      address: (v, t) => (!!v && v.toString().trim().length > 0) || t('required'),

      // the profile of a user: the same rules as the server (Schema.UserProfile); an empty field is optional
      nameLength: (v, t) => (v?.toString().trim().length || 0) <= 128 || t('name.invalid'),
      phoneNumber: (v, t) => !v || (v.length <= 32 && /^[\d+\-. ]*$/.test(v)) || t('phoneNumber.invalid'),
      addressLength: (v, t) => !v || v.length <= 256 || t('address.invalid'),
      credits: (v, t) => {
        // credits must be a number greater than or equal to zero
        const n = Number(v);
        return (n != null && !Number.isNaN(n) && n >= 0 && n <= 1024) || t('credits.limits') || t('required');
      },
      required: (v, t) => !!v || t('required'),
      passwordReq: (v, t) => (!!v && v.toString().trim().length > 0) || t('password.current.required'),
      // min 8 chars
      passwordNewReq: (v, t) => (!!v && v.toString().trim().length > 0) || t('password.new.required'),
      passwordMinLength: (v, t) => (!!v && v.toString().trim().length >= 8) || t('password.new.length'),
      passwordComplex: (v, t) => {
        // client-side password strength rule: uppercase, lowercase, digit, special char
        const passwordRegex = /(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}/;
        return (!!v && passwordRegex.test(v)) || t('password.new.complexity');
      },
      confirmPassword: (v, t, password) => (!!v && v === password) || t('password.must.match'),
    },

    /**
     * add
     * options: { successKey? } the text of the success ('invite.success' for an invite: its answer is the same for a
     * new user, an existing user and a member, so the UI can only say that the invitation was sent)
     * returns true when added (the snackbar tells the result)
     */
    add: async (apiFn, payload, snackbar, t, options = null) => {
      try {
        await apiFn.create(payload);

        if (snackbar) {
          snackbar.text.value = t(options?.successKey || 'add.success');
          snackbar.color.value = 'success';
          snackbar.ref.value = true;
        }

        return true;
      } catch (e) {
        console.error('Error adding:', e);
        const errText = Utils.getErrorText(e, t);

        if (snackbar) {
          snackbar.text.value = (t('add.error') || 'Error adding') + ' - ' + errText;
          snackbar.color.value = 'error';
          snackbar.ref.value = true;
        }

        return false;
      }
    },

    /**
     * update
     * options: { successKey? } the text of the success
     * returns true when updated (the snackbar tells the result)
     */
    update: async (apiFn, itemID, payload, snackbar, t, options = null) => {
      try {
        await apiFn.update(itemID, payload);

        if (snackbar) {
          snackbar.text.value = t(options?.successKey || 'update.success');
          snackbar.color.value = 'success';
          snackbar.ref.value = true;
        }

        return true;
      } catch (e) {
        console.error('Error updating:', e);

        // refused, because it was already changed: this is told, it is not a failure
        // example: the cancel of a job that ended after the list was read
        if (e?.response?.status === 409 && options?.conflictKey) {
          if (snackbar) {
            snackbar.text.value = t(options.conflictKey);
            snackbar.color.value = 'info';
            snackbar.ref.value = true;
          }

          return false;
        }

        const errText = Utils.getErrorText(e, t);

        if (snackbar) {
          snackbar.text.value = (t('update.error') || 'Error updating') + ' - ' + errText;
          snackbar.color.value = 'error';
          snackbar.ref.value = true;
        }

        return false;
      }
    },

    /**
     * trim a field
     */
    trimField: (itemData, field) => {
      if (itemData[field]) {
        itemData[field] = itemData[field].toString().trim();
      }
    },

    trimFields: (itemData, fields) => {
      for (const field of fields) {
        Utils.Edit.trimField(itemData, field);
      }
    },
  },
};

export default Utils;
