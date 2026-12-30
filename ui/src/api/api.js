import axios from 'axios';
import { useAuthStore, useAppStore } from '../stores/stores.js';
import { processLoginResponse, getRolesPermissions } from '../auth.js';
import i18n from '../i18n.js';

import { SMALL_API_URL } from './api.url.js';

// the pages that are opened without a session
const PublicPages = ['/login', '/reset-password', '/setup-account'];

// Default to sending credentials (cookies). Server must allow credentials and a specific origin.
const instance = axios.create({
  baseURL: SMALL_API_URL,
  withCredentials: true,
});

/**
 * request
 */
instance.interceptors.request.use((config) => {
  try {
    const tenantID = useAppStore()?.tenantID;
    config.headers = config.headers || {};
    if (tenantID) {
      config.headers['x-tenant-id'] = tenantID;
    }

    // the language of the UI: a search of a translated field (_lang_<language>.status) is done in the language shown
    config.headers['x-lang'] = i18n.global.locale.value;
    // Do NOT add Authorization header; authentication is cookie-based (HttpOnly).
  } catch (e) {
    // ignore
  }

  return config;
});

// the code of a refusal (403) because the school of the request can not be used (UsersAuthConstants)
const SchoolUnavailableCode = 'school-unavailable';

/**
 * a request refused (403) during a session: the agreements may have to be accepted (a document changed after the login),
 * so the current user is read again and its pending agreements are kept (the layout then asks for them); one read at a
 * time
 */
let refreshingAgreements = null;
function refreshAgreements() {
  refreshingAgreements ??= instance
    .get('/users-auth/me')
    .then((response) => {
      const authStore = useAuthStore();
      if (authStore?.raw) {
        authStore.save({ raw: { ...authStore.raw, agreementsPending: response.data?.agreementsPending || [] } });
      }
    })
    .catch(() => {
      // ignore: a 401 sends to the login
    })
    .finally(() => {
      refreshingAgreements = null;
    });
  return refreshingAgreements;
}

/**
 * response
 */
instance.interceptors.response.use(
  (res) => res,
  async (err) => {
    try {
      const url = err.config?.url || '';

      // the school of the request can not be used (a portal admin disabled it, or the user is not a member anymore):
      // the session goes on, the school is forgotten and the school selection is shown (only the active schools)
      const isSchoolUnavailable = err.response?.status === 403 && err.response?.data?.code === SchoolUnavailableCode;
      if (isSchoolUnavailable) {
        useAppStore()?.saveTenant(null, null);
        if (globalThis.location.pathname !== '/tenants') {
          globalThis.location.href = '/tenants';
        }
      } else if (err.response?.status === 403 && useAuthStore()?.raw && !url.startsWith('/users-auth/me')) {
        // the page gets the error of its request now, it does not need the agreements for it
        /* no await */ refreshAgreements();
      }

      if (err.response?.status === 401) {
        const current = globalThis.location.pathname + globalThis.location.search;
        const tenantID = useAppStore()?.tenantID;

        // the public pages (login, set a password from an emailed link) are not sent to the login
        const isPublicPage = PublicPages.some((page) => current.startsWith(page));
        if (!isPublicPage) {
          const loginUrl = `/login?tenantID=${encodeURIComponent(tenantID)}&next=${encodeURIComponent(current)}`;
          globalThis.location.href = loginUrl;
        }
      }
    } catch (e) {
      // ignore
    }

    return Promise.reject(err);
  }
);

/**
 * Bootstrap: restore session from cookie on app init (after page refresh)
 * Calls /users-auth/me to validate cookie and get current user data
 * Restores tenantID from localStorage if it's valid (in user's schools list)
 * If cookie is invalid, returns error (interceptor will redirect to login)
 */
export async function bootstrapAuthFromCookie() {
  try {
    const response = await instance.get('/users-auth/me');
    if (response.status === 200) {
      // restore auth store with user data (schools, username, etc.)
      await processLoginResponse(response);

      // the school chosen before the refresh: its id is kept in localStorage, the permissions only in memory, so the
      // store is loaded first, then the school is checked against the schools of the user and its permissions are
      // rebuilt (without them the menu and the pages are empty)
      const appStore = useAppStore();
      const savedTenantID = appStore.load()?.tenantID || null;
      if (savedTenantID && Array.isArray(response.data?.schools)) {
        // validate that tenantID is one of the user's active schools, with roles
        const isValid = response.data.schools.some(
          (s) => s.id === savedTenantID && s.status === 'active' && Array.isArray(s.roles) && s.roles.length > 0
        );
        if (isValid) {
          // restore tenant from localStorage
          const permissions = getRolesPermissions(savedTenantID, response.data);
          appStore.saveTenant(savedTenantID, permissions);
        } else {
          // invalid tenantID; clear it
          appStore.saveTenant(null, null);
        }
      }

      return { status: 200, user: response.data };
    }
  } catch (e) {
    if (e.response?.status === 401) {
      // no valid cookie; user is not authenticated
      return { status: 401, error: 'Not authenticated' };
    }

    return { status: 401, error: e.message };
  }
}

const Api = {
  // Schools API
  getSchools: (params) => instance.get(`/schools?${params}`),
  getSchool: (id) => instance.get(`/schools/${id}`),
  updateSchool: (id, data) => instance.put(`/schools/${id}`, data),
  deleteSchool: (id) => instance.delete(`/schools/${id}`), // only a portal admin
  // the admin of a school disables its own school with its current password (only a portal admin makes it active again)
  disableSchool: (id, password) => instance.patch(`/schools/${id}`, { set: { status: 'disabled' }, password }),
  // the settings of a school (its admins): what happens to the removed users
  getSchoolSettings: (id) => instance.get(`/schools/${id}/settings`),
  updateSchoolSettings: (id, data) => instance.put(`/schools/${id}/settings`, data),
  // resync the references of a school, or of all the schools, in background, with a job (portal admin only)
  resyncSchool: (id) => instance.post(`/resync/${id}`),
  resyncAllSchools: () => instance.post('/resync'),

  // Admins API
  getAdmins: (params) => instance.get(`/admins?${params}`),
  getAdmin: (id) => instance.get(`/admins/${id}`),
  // an invitation into the selected school with this role (a new user, or a role added to an existing one)
  inviteAdmin: (data) =>
    Api.invite({
      email: data.email /*new user email*/,
      language: data.language, // the language of the invitation (none: the one of the UI)
      school: { role: 'admin' },
    }),
  // the name of the admin is the one of its user: it changes the user (the record follows it)
  updateAdminUser: (id, data) => Api.updateUser(id, data),
  deleteAdmin: (id) => instance.delete(`/admins/${id}`),

  // Students API
  getStudents: (params) => instance.get(`/students?${params}`),
  getStudent: (id) => instance.get(`/students/${id}`),
  // an invitation into the selected school with this role (a new user, or a role added to an existing one)
  inviteStudent: (data) =>
    Api.invite({
      email: data.email /*new user email*/,
      language: data.language, // the language of the invitation (none: the one of the UI)
      school: { role: 'student' },
    }),
  // the name of the student is the one of its user: it changes the user (the record follows it)
  updateStudentUser: (id, data) => Api.updateUser(id, data),
  deleteStudent: (id) => instance.delete(`/students/${id}`),
  updateStudentClasses: (id, newIds, removeIds) =>
    instance.patch(`/students/${id}`, {
      add: {
        classes: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        classes: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),

  // Professors API
  getProfessors: (params) => instance.get(`/professors?${params}`),
  getProfessor: (id) => instance.get(`/professors/${id}`),
  // an invitation into the selected school with this role (a new user, or a role added to an existing one)
  inviteProfessor: (data) =>
    Api.invite({
      email: data.email /*new user email*/,
      language: data.language, // the language of the invitation (none: the one of the UI)
      school: { role: 'professor' },
    }),
  // the name of the professor is the one of its user: it changes the user (the record follows it)
  updateProfessorUser: (id, data) => Api.updateUser(id, data),
  deleteProfessor: (id) => instance.delete(`/professors/${id}`),
  updateProfessorClasses: (id, newIds, removeIds) =>
    instance.patch(`/professors/${id}`, {
      add: {
        classes: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        classes: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),

  // Groups API
  getGroups: (params) => instance.get(`/groups?${params}`),
  getGroup: (id) => instance.get(`/groups/${id}`),
  createGroup: (data) => instance.post(`/groups`, { ...data, students: data.students || [] }),
  updateGroup: (id, data) => instance.put(`/groups/${id}`, data),
  deleteGroup: (id) => instance.delete(`/groups/${id}`),
  updateGroupStudents: (id, newIds, removeIds) =>
    instance.patch(`/groups/${id}`, {
      add: {
        students: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        students: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),

  // Locations API
  getLocations: (params) => instance.get(`/locations?${params}`),
  getLocation: (id) => instance.get(`/locations/${id}`),
  createLocation: (data) => instance.post(`/locations`, data),
  updateLocation: (id, data) => instance.put(`/locations/${id}`, data),
  deleteLocation: (id) => instance.delete(`/locations/${id}`),

  // Events API
  getEvents: (params) => instance.get(`/events?${params}`),
  getGlobalEvents: (params) => instance.get(`/events/global?${params}`), // portal admin only: the events outside the schools
  getEvent: (id) => instance.get(`/events/${id}`),

  // Jobs API: the progress of the long works of a school (getJobs without the inner jobs)
  getJobs: (params) => instance.get(`/jobs?${params}`),
  getJob: (id) => instance.get(`/jobs/${id}`),
  updateJobState: (id, data) => instance.put(`/jobs/${id}/state`, data), // only { state: 'cancelled' }

  // Classes API
  getClasses: (params) => instance.get(`/classes?${params}`),
  getClass: (id) => instance.get(`/classes/${id}`),
  createClass: (data) => instance.post(`/classes`, data),
  updateClass: (id, data) => instance.put(`/classes/${id}`, data),
  deleteClass: (id) => instance.delete(`/classes/${id}`),

  // Schedules API
  getSchedules: (params) => instance.get(`/schedules?${params}`),
  getSchedule: (id) => instance.get(`/schedules/${id}`),
  createSchedule: (data) =>
    instance.post(`/schedules`, {
      ...data,
      schedules: data.schedules || [],
      professors: data.professors || [],
      groups: data.groups || [],
      students: data.students || [],
    }),
  updateSchedule: (id, data) => instance.put(`/schedules/${id}`, data),
  deleteSchedule: (id) => instance.delete(`/schedules/${id}`),
  updateScheduleInnerSchedules: (id, newObjs, removeObjs) =>
    instance.patch(`/schedules/${id}`, {
      add: {
        schedules: (newObjs || []).map((item) => {
          return { frequency: item.frequency, timestamp: item.timestamp, location: item.location, status: item.status };
        }),
      },
      remove: {
        schedules: (removeObjs || []).map((id) => {
          return { id };
        }),
      },
    }),
  updateScheduleGroups: (id, newIds, removeIds) =>
    instance.patch(`/schedules/${id}`, {
      add: {
        groups: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        groups: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),
  updateScheduleProfessors: (id, newIds, removeIds) =>
    instance.patch(`/schedules/${id}`, {
      add: {
        professors: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        professors: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),
  updateScheduleStudents: (id, newIds, removeIds) =>
    instance.patch(`/schedules/${id}`, {
      add: {
        students: (newIds || []).map((id) => {
          return { id };
        }),
      },
      remove: {
        students: (removeIds || []).map((id) => {
          return { id };
        }),
      },
    }),

  // Users API
  getUser: (id) => instance.get(`/users/${id}`),
  updateUser: (id, data) => instance.put(`/users/${id}`, data),
  updateUserStatus: (id, data) => instance.put(`/users/${id}/status`, data), // portal admin only
  getUsers: (params) => instance.get(`/users?${params}`), // portal admin only: all the users

  // Auth
  // Cookie-based auth by default (withCredentials true)
  // the cookie of the session is sent and kept by every call (the instance has withCredentials)
  login: (credentials) => instance.post('/users-auth/login', credentials),
  logout: () => instance.post('/users-auth/logout', {}),

  resetUserPassword: (data) => instance.post(`/users-auth/reset-password`, data),
  // the token of an emailed link is sent in a header, never in a url
  validateResetToken: (token) =>
    instance.get(`/users-auth/reset-token/validate`, { headers: { 'x-reset-token': token } }),
  setPasswordWithResetToken: (token, password) =>
    instance.put(`/users-auth/reset-token/password`, { password }, { headers: { 'x-reset-token': token } }),
  // the link of an invitation: set up the account (the first password and the profile); its own header
  validateSetupToken: (token) =>
    instance.get(`/users-auth/setup-token/validate`, { headers: { 'x-setup-token': token } }),
  // agreements: the versions of the agreements that the user read and accepts ({ eula, terms, privacy })
  setupAccount: (token, password, profile, agreements) =>
    instance.put(
      `/users-auth/setup-token/account`,
      { password, profile, agreements },
      { headers: { 'x-setup-token': token } }
    ),

  // the agreements (the legal documents) and the text of one, in the language of the UI (public), and their acceptance
  // by the user itself ({ eula, terms, privacy }: the versions it read)
  getAgreements: () => instance.get(`/users/agreements`),
  getAgreement: (name) => instance.get(`/users/agreements/${name}`),
  acceptAgreements: (userID, versions) => instance.post(`/users/${userID}/agreements`, versions),

  currentUsername: () => useAuthStore()?.raw?.username /*current username*/,

  updateUserPassword: (data) => instance.put(`/users-auth/password`, data),
  updateUsername: (data) => instance.put(`/users-auth/id`, data),

  // the current user deletes its account with its current password: { password } (it is logged out)
  deleteAccount: (data) => instance.delete(`/users-auth`, { data }),

  invite: (data) => instance.post(`/users-auth/invite`, data),

  updateUserSchool: (uid, data) => instance.patch(`/users-auth/school/user/${uid}`, data),

  // Portal admins (users of the portal school, selected tenant), portal admin only
  getPortalAdmins: (params) => instance.get(`/users/portal-admins?${params}`),
  getSchoolAdmins: (schoolID, params) => instance.get(`/users/school-admins/${schoolID}?${params}`), // portal admin only
  // invites a user as admin of that school (the same invite, for the named school)
  // language: of the invitation (its email, a new user; none: the one of the UI)
  inviteSchoolAdmin: (schoolID, email, language) =>
    Api.invite({ email, language, school: { id: schoolID, role: 'admin' } }), // portal admin only
  // removes the admin role on that school (the user is kept), also the last admin (a new one can be invited)
  removeSchoolAdmin: (schoolID, userID) => instance.delete(`/users/school-admins/${schoolID}/${userID}`), // portal admin only
  removePortalAdmin: (userID) => Api.updateUserSchool(userID, { remove: { roles: ['portal-admin'] } }),

  // Auth for portal admin
  // invite a user to the portal school (selected tenant), the user becomes portal admin
  invitePortalAdmin: (email, language) => Api.invite({ email, language, school: { role: 'portal-admin' } }),

  // signup new school
  signup: (data) => instance.post(`/users-auth/signup`, data),
};

export default Api;
