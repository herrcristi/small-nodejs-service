import { useAppStore, useAuthStore } from './stores/stores.js';
import { setLanguage } from './i18n.js';

/**
 * the answer of a login (or of /users-auth/me at the bootstrap): the user, its schools and its language are kept in
 * the store; the session is only in the HttpOnly cookie (set by the API, never read by the UI)
 * e.g. { userID, username, name, language, schools: [{ id, name, status, roles }] }
 */
export async function processLoginResponse(response) {
  try {
    const data = response?.data ? response.data : response;

    // Persist minimal user info in-memory. Cookie-only mode: do not persist tokens.
    const s = useAuthStore();
    s.save({ raw: data });

    // the UI in the language of the user (its profile)
    setLanguage(data?.language);

    // if only one school is active, set it as current tenantID (the other schools, disabled or pending, can not be used)
    let tenantID = null;
    const schools = Array.isArray(data?.schools) ? data.schools : [];
    const activeSchools = schools.filter((school) => school.status === 'active');
    if (activeSchools.length === 1) {
      tenantID = activeSchools[0].id;
      useAppStore()?.saveTenant(tenantID, getRolesPermissions(tenantID, data));
    }

    // NOTE: Removed client-side assignment of server-provided cookie values.
    // Cookies should be set by the server using `Set-Cookie; HttpOnly; Secure; SameSite=...`.
    // Relying on document.cookie for auth cookies is insecure and can be abused.

    return { status: 200, tenantID };
  } catch (e) {
    console.error('Error processing login response', e);
    return { status: 401, error: { message: e.message, error: e } };
  }
}

/**
 * the pages of each role: what it reads, and what it changes (the server decides, config.roles.routes.json: these only
 * show the pages and the buttons); the fields that are hidden in the pages of a school (the emails) come from the server
 * with each school (hideFields, src/services/roles.permissions.js)
 */
const MemberPages = ['students', 'professors', 'groups', 'locations', 'classes', 'schedules'];
const SchoolPages = [...MemberPages, 'admins'];
const PortalPages = ['schools', 'users'];
const RolesPages = {
  student: { read: MemberPages, write: [] },
  professor: { read: MemberPages, write: [] },
  // settings: of the school; jobs: the long works of the services, a change is a cancel
  admin: { read: [...SchoolPages, 'settings', 'events', 'jobs'], write: [...SchoolPages, 'settings', 'jobs'] },
  // users: all the users of the portal; globalEvents: the events outside the schools (logins, password resets); jobs: of the
  // Portal School (the emails a portal admin asked for, the password resets)
  'portal-admin': { read: [...PortalPages, 'globalEvents', 'jobs'], write: [...PortalPages, 'jobs'] },
};

/**
 * get current roles permissions: the pages of the roles in the school, and the fields that are hidden in them
 * returns { <page>: { read, write }, hideFields: { students: [ fields ], 'groups.students': [ fields ], ... } }
 */
export function getRolesPermissions(tenantID, loginData) {
  try {
    // filter for current tenantID and active status
    const schools = Array.isArray(loginData?.schools) ? loginData.schools : [];
    const school = schools.find((s) => s.id === tenantID && s.status === 'active');
    const rolesPages = (school?.roles || []).map((role) => RolesPages[role]).filter((pages) => pages);

    const permissions = { hideFields: school?.hideFields || {} };
    const allPages = new Set(Object.values(RolesPages).flatMap(({ read }) => read));
    for (const page of allPages) {
      permissions[page] = {
        read: rolesPages.some(({ read }) => read.includes(page)) ? 1 : 0,
        write: rolesPages.some(({ write }) => write.includes(page)) ? 1 : 0,
      };
    }

    return permissions;
  } catch (e) {
    console.error('Error processing roles permissions', e);
    return null;
  }
}
