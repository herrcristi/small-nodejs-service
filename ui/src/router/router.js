// import Vue from 'vue';
import { createRouter, createWebHistory } from 'vue-router';

import Schools from '../components/api.schools.vue';
import Users from '../components/api.users.vue';
import Admins from '../components/api.admins.vue';
import Students from '../components/api.students.vue';
import Professors from '../components/api.professors.vue';
import Groups from '../components/api.groups.vue';
import Locations from '../components/api.locations.vue';
import Events from '../components/api.events.vue';
import Jobs from '../components/api.jobs.vue';
import Classes from '../components/api.classes.vue';
import Schedules from '../components/api.schedules.vue';
import Dashboard from '../components/base.dashboard.vue';

import Login from '../components/api.user.login.vue';
import ResetPassword from '../components/api.user.reset.password.vue';
import SetupAccount from '../components/api.user.setup.account.vue';
import TenantSelect from '../components/base.tenant.select.vue';
import Profile from '../components/api.user.profile.vue';
import SchoolSettings from '../components/api.school.settings.vue';

import { useAppStore } from '../stores/stores.js';

// the bootstrap (the session and the school restored from the cookie, main.js): the guard waits for it, so the first
// navigation (a deep link, a refresh) is checked with the permissions of the user, like the next ones
let resolveBootstrap = null;
const bootstrapDone = new Promise((resolve) => {
  resolveBootstrap = resolve;
});

export function setBootstrapComplete() {
  resolveBootstrap();
}

const Router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'Home',
      component: Dashboard, // the schools for the portal school, the schedules for the other schools
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Dashboard', to: '/' }],
      },
    },
    {
      path: '/schools',
      name: 'Schools',
      component: Schools,
      meta: {
        requiresAuth: true,
        requiresPortalAdmin: true,
        breadcrumbs: [{ text: 'Schools', to: '/schools' }],
      },
    },
    {
      path: '/users',
      name: 'Users',
      component: Users,
      meta: {
        requiresAuth: true,
        requiresPortalAdmin: true,
        breadcrumbs: [{ text: 'Users', to: '/users' }],
      },
    },
    {
      path: '/admins',
      name: 'Admins',
      component: Admins,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Admins', to: '/admins' }],
      },
    },
    {
      path: '/students',
      name: 'Students',
      component: Students,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Students', to: '/students' }],
      },
    },
    {
      path: '/professors',
      name: 'Professors',
      component: Professors,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Professors', to: '/professors' }],
      },
    },
    {
      path: '/groups',
      name: 'Groups',
      component: Groups,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Groups', to: '/groups' }],
      },
    },
    {
      path: '/locations',
      name: 'Locations',
      component: Locations,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Locations', to: '/locations' }],
      },
    },
    {
      path: '/events',
      name: 'Events',
      component: Events,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Events', to: '/events' }],
      },
    },
    {
      path: '/events/global',
      name: 'GlobalEvents',
      component: Events,
      props: { global: true }, // the events outside the schools
      meta: {
        requiresAuth: true,
        requiresPortalAdmin: true,
        breadcrumbs: [{ text: 'Global Events', to: '/events/global' }],
      },
    },
    {
      path: '/jobs',
      name: 'Jobs',
      component: Jobs,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Jobs', to: '/jobs' }],
      },
    },
    {
      path: '/classes',
      name: 'Classes',
      component: Classes,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Classes', to: '/classes' }],
      },
    },
    {
      path: '/schedules',
      name: 'Schedules',
      component: Schedules,
      meta: {
        requiresAuth: true,
        breadcrumbs: [{ text: 'Schedules', to: '/schedules' }],
      },
    },
    {
      path: '/settings',
      name: 'Settings',
      component: SchoolSettings,
      meta: {
        requiresAuth: true,
        requiresSchoolAdmin: true,
        breadcrumbs: [{ text: 'Settings', to: '/settings' }],
      },
    },
    {
      path: '/login',
      name: 'Login',
      component: Login,
      meta: { requiresAuth: false, noLayout: true },
      props: (route) => ({ tenantID: route.query.tenantID, next: route.query.next || '/' }),
    },
    {
      // the page of the emailed link of a reset (set a new password); the token is in the url fragment
      path: '/reset-password',
      name: 'ResetPassword',
      component: ResetPassword,
      meta: { requiresAuth: false, noLayout: true },
    },
    {
      // the page of the emailed link of an invitation (set up the account: the first password and the profile); the
      // token is in the url fragment
      path: '/setup-account',
      name: 'SetupAccount',
      component: SetupAccount,
      meta: { requiresAuth: false, noLayout: true },
    },
    {
      path: '/tenants',
      name: 'Tenants',
      component: TenantSelect,
      // the header of the app with the user menu (profile, logout), without the menu of the pages: no school is chosen
      meta: { requiresAuth: true, noMenu: true },
      props: (route) => ({ tenantID: route.query.tenantID, next: route.query.next || '/' }),
    },
    {
      path: '/profile',
      name: 'Profile',
      component: Profile,
      // the profile is of the user, not of a school: also without a school (a user that is not in any school)
      meta: { requiresAuth: true, noTenant: true, breadcrumbs: [{ text: 'Profile', to: '/profile' }] },
    },
  ],
});

// navigation guard - redirect to /login if route requires auth and user is not authenticated
// cookie is sent automatically by browser; 401 responses are caught by interceptors
// e.g. /schools opened directly by a school admin -> '/' (it is not a portal admin), after the bootstrap
Router.beforeEach(async (to) => {
  if (!to.meta || to.meta.requiresAuth === false) {
    return true;
  }

  // the first navigation starts before the bootstrap ends (app.use(Router)): it waits for it, never skips the checks
  await bootstrapDone;

  const appStore = useAppStore();
  const tenantID = appStore?.tenantID;
  const nextPath = encodeURIComponent(to.fullPath || to.path || '/');

  // check tenant
  if (tenantID) {
    if (to.meta.requiresPortalAdmin && !appStore?.rolesPermissions?.schools?.read) {
      return '/';
    }
    if (to.meta.requiresSchoolAdmin && !appStore?.rolesPermissions?.settings?.read) {
      return '/';
    }

    return true;
  }

  // redirect to tenant select if authenticated but no tenant selected (a page without a school is opened)
  if (to.path === '/tenants' || to.meta.noTenant) {
    return true;
  }

  return { path: '/tenants', query: { next: nextPath } };
});

export default Router;
