<template>
  <v-app>
    <v-app-bar app color="primary" dark>
      <v-app-bar-title>Small App</v-app-bar-title>

      <v-spacer />

      <!-- the language of the UI (kept in the profile of the user) -->
      <LanguageMenu :userID="userID" />

      <div class="d-flex align-center">
        <v-menu offset-y>
          <template #activator="{ props }">
            <v-btn v-bind="props" class="d-flex align-center" text>
              <v-avatar class="me-2" size="32" color="secondary">
                <span class="avatar-initials">{{ initials }}</span>
              </v-avatar>
              <div class="me-2">{{ t('hi_user', { user: userName }) }}</div>
            </v-btn>
          </template>

          <v-list>
            <!-- the profile is always there (also without a school); the school selection is hidden on its own page -->
            <v-list-item link @click="goProfile" v-if="!isProfilePage">
              <v-list-item-title>{{ t('profile') }}</v-list-item-title>
            </v-list-item>
            <v-list-item link @click="goTenants" v-if="!isTenantsPage">
              <v-list-item-title>{{ t('tenants') }}</v-list-item-title>
            </v-list-item>
            <v-list-item @click="doLogout">
              <v-list-item-title>{{ t('logout') }}</v-list-item-title>
            </v-list-item>
          </v-list>
        </v-menu>
      </div>
    </v-app-bar>

    <!-- the menu of the pages (not on a page without it, like the school selection), in regions: the daily pages, the
         people, the setup of the school, and at the bottom the jobs, the events and the settings; compact, so all of it fits
         without a scroll -->
    <v-navigation-drawer app permanent color="primary" dark v-if="showMenu">
      <!-- the daily pages -->
      <v-list density="compact" class="py-1">
        <v-list-item link to="/">
          <v-list-item-title>{{ t('home') }} </v-list-item-title>
        </v-list-item>
        <v-list-item link to="/schools" v-if="permissions.schools?.read">
          <v-list-item-title>{{ t('schools') }}</v-list-item-title>
        </v-list-item>
        <v-list-item link to="/schedules" v-if="permissions.schedules?.read">
          <v-list-item-title>{{ t('schedules') }}</v-list-item-title>
        </v-list-item>
        <v-list-item link to="/groups" v-if="permissions.groups?.read">
          <v-list-item-title>{{ t('groups') }}</v-list-item-title>
        </v-list-item>
      </v-list>

      <!-- the people -->
      <template v-if="hasPeopleMenu">
        <v-divider class="menu-divider" />
        <v-list density="compact" class="py-1">
          <v-list-item link to="/users" v-if="permissions.users?.read">
            <v-list-item-title>{{ t('users') }}</v-list-item-title>
          </v-list-item>
          <v-list-item link to="/admins" v-if="permissions.admins?.read">
            <v-list-item-title>{{ t('admins') }}</v-list-item-title>
          </v-list-item>
          <v-list-item link to="/students" v-if="permissions.students?.read">
            <v-list-item-title>{{ t('students') }}</v-list-item-title>
          </v-list-item>
          <v-list-item link to="/professors" v-if="permissions.professors?.read">
            <v-list-item-title>{{ t('professors') }}</v-list-item-title>
          </v-list-item>
        </v-list>
      </template>

      <!-- the setup of the school -->
      <template v-if="hasSetupMenu">
        <v-divider class="menu-divider" />
        <v-list density="compact" class="py-1">
          <v-list-item link to="/locations" v-if="permissions.locations?.read">
            <v-list-item-title>{{ t('locations') }}</v-list-item-title>
          </v-list-item>
          <v-list-item link to="/classes" v-if="permissions.classes?.read">
            <v-list-item-title>{{ t('classes') }}</v-list-item-title>
          </v-list-item>
        </v-list>
      </template>

      <!-- at the bottom of the menu: the jobs, the events and the settings of the school -->
      <template v-slot:append>
        <template v-if="hasBottomMenu">
          <v-divider class="menu-divider" />
          <v-list density="compact" class="py-1">
            <v-list-item link to="/jobs" v-if="permissions.jobs?.read">
              <v-list-item-title>{{ t('jobs') }}</v-list-item-title>
            </v-list-item>
            <v-list-item link to="/events" v-if="permissions.events?.read">
              <v-list-item-title>{{ t('events') }}</v-list-item-title>
            </v-list-item>
            <v-list-item link to="/events/global" v-if="permissions.globalEvents?.read">
              <v-list-item-title>{{ t('events.global') }}</v-list-item-title>
            </v-list-item>
            <v-list-item link to="/settings" v-if="permissions.settings?.read">
              <v-list-item-title>{{ t('settings') }}</v-list-item-title>
            </v-list-item>
          </v-list>
        </template>
      </template>
    </v-navigation-drawer>

    <v-main>
      <v-container fluid>
        <div v-if="showMenu && breadcrumbs?.length" class="breadcrumbs mb-4">
          <RouterLink v-for="(b, i) in breadcrumbs" :key="i" :to="b.to || b.href" class="breadcrumb-link">
            {{ b.text }}
            <span v-if="i < breadcrumbs.length - 1" class="mx-2">/</span>
          </RouterLink>
        </div>

        <!-- the agreements to accept before using the account: asked instead of the page -->
        <AgreementsAccept v-if="agreementsPending" @logout="doLogout" />
        <slot v-else />
      </v-container>
    </v-main>

    <v-footer app padless>
      <v-col class="text-center">
        © Small NodeJS Service
        <span class="mx-2">·</span>
        <AgreementsLinks />
      </v-col>
    </v-footer>
  </v-app>
</template>

<script setup>
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore, useAppStore } from '../stores/stores.js';
import Api from '../api/api.js';
import { useI18n } from 'vue-i18n';
import LanguageMenu from './base.language.menu.vue';
import AgreementsLinks from './base.agreements.links.vue';
import AgreementsAccept from './api.user.agreements.vue';
const { t } = useI18n();

/**
 * props
 */
const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const appStore = useAppStore();

/**
 * the user menu: the profile and the school selection are not offered on their own pages
 */
const hasTenant = computed(() => !!appStore?.tenantID);
const isTenantsPage = computed(() => route.path === '/tenants');
const isProfilePage = computed(() => route.path === '/profile');

/**
 * the agreements that the user has not accepted (an account created before them, or a changed document): until they are
 * accepted, they are asked instead of the page (the server refuses the other requests of the user)
 */
const agreementsPending = computed(() => (authStore?.raw?.agreementsPending || []).length > 0);

/**
 * the menu of the pages and the breadcrumbs: not on a page with meta noMenu (the school selection), not without a
 * school (the profile of a user that is not in any school: the pages are of a school), and not while the agreements are
 * asked
 */
const showMenu = computed(() => !route.meta?.noMenu && hasTenant.value && !agreementsPending.value);

/**
 * breadcrumbs
 */
const breadcrumbs = computed(() => {
  // Prefer route.meta.breadcrumbs when provided as an array of { text, to }
  if (Array.isArray(route.meta?.breadcrumbs) && route.meta.breadcrumbs.length) {
    return route.meta.breadcrumbs;
  }

  // Fallback: build from path segments
  const parts = route.path.split('/').filter(Boolean);
  let accPath = '';
  return parts.map((p) => {
    accPath += `/${p}`;
    return { text: p.charAt(0).toUpperCase() + p.slice(1), to: accPath };
  });
});

/**
 * the user logged in (its profile keeps the language of the UI)
 */
const userID = computed(() => authStore?.raw?.userID || null);

/**
 * userName
 */
const userName = computed(() => {
  return authStore?.raw?.name || authStore?.raw?.username || 'User';
});

/**
 * initials
 */
const initials = computed(() => {
  const n = userName.value || '';
  return n
    .split(' ')
    .map((p) => p.charAt(0).toUpperCase())
    .slice(0, 2)
    .join('');
});

/**
 * permissions
 */
const permissions = computed(() => {
  const p = appStore?.rolesPermissions || {};
  return p;
});

/**
 * the regions of the menu that have a page for the user (a region without one is not shown, nor its divider)
 */
const hasPeopleMenu = computed(() => {
  const p = permissions.value;
  return !!(p.users?.read || p.admins?.read || p.students?.read || p.professors?.read);
});
const hasSetupMenu = computed(() => !!(permissions.value.locations?.read || permissions.value.classes?.read));
const hasBottomMenu = computed(() => {
  const p = permissions.value;
  return !!(p.jobs?.read || p.events?.read || p.globalEvents?.read || p.settings?.read);
});

/**
 * profile
 */
function goProfile() {
  router.push('/profile');
}

/**
 * tenants
 */
function goTenants() {
  const current = globalThis.location.pathname + globalThis.location.search;
  const tenantID = appStore?.tenantID;
  const tenantParam = encodeURIComponent(tenantID || '');
  const nextParam = encodeURIComponent(current);
  router.push(`/tenants?tenantID=${tenantParam}&next=${nextParam}`);
}

/**
 * logout
 */
async function doLogout() {
  // save next and tenant to re-use after logout redirect
  const current = globalThis.location.pathname + globalThis.location.search;
  const tenantID = appStore?.tenantID;
  try {
    // with the cookie: the server ends this session (a logout without it would end nothing)
    await Api.logout();
  } catch (e) {
    // ignore logout errors
  } finally {
    authStore.clear();
    appStore.clear(); // also clears tenantID from localStorage
    const tenantParam = encodeURIComponent(tenantID || '');
    const nextParam = encodeURIComponent(current);
    router.push(`/login?tenantID=${tenantParam}&next=${nextParam}`);
  }
}
</script>

<style scoped>
.avatar-initials {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  color: white;
  font-weight: 600;
}
/* the lines between the regions of the menu: visible on the dark menu */
.menu-divider {
  border-color: rgba(255, 255, 255, 0.5);
  opacity: 1;
  margin: 4px 12px;
}
/* Add layout-specific styles here */
</style>
