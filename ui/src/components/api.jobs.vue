<template>
  <v-card v-if="read || write" class="jobs">
    <!-- 
          the jobs of the school (for a portal admin: of the Portal School): the progress of the works done by the services
    -->
    <ApiTableServer
      ref="tableServer"
      title="jobs"
      :fields="apiFields.fields"
      :projectionFields="apiFields.projectionFields"
      :sortFields="apiFields.sortFields"
      :filterFields="apiFields.filterFields"
      :apiFn="apiFn"
      :read="read"
      :write="write"
      :details="details"
      :expand="expand"
      @detailsItem="openDetails($event)"
    >
      <!-- 
        refresh: a new job is shown only when it is asked (the jobs in progress are updated regularly)
      -->
      <template v-slot:top.add>
        <v-btn
          icon="mdi-refresh"
          size="small"
          variant="text"
          :title="t('refresh')"
          :disabled="refreshCall.inProgress"
          :loading="refreshCall.loading"
          @click="refresh"
        ></v-btn>
      </template>

      <!-- 
        cancel, for a job that did not end (always in a div: a slot without any element shows the default actions of the
        table, the edit icon)
      -->
      <template #item.actions="{ item }">
        <div>
          <ActionIcon
            v-if="write && !ComponentsUtils.isJobEnded(item.state)"
            icon="mdi-stop-circle-outline"
            color="error"
            :title="t('job.cancel')"
            :disabled="cancelCalls.isInProgress(item.id)"
            :loading="cancelCalls.isLoading(item.id)"
            @click="openCancel(item)"
          />
        </div>
      </template>

      <!-- 
        more info: who created it, its last update and its inner jobs
      -->
      <template v-slot:expanded-row="{ item, columns }">
        <tr>
          <td :colspan="columns.length" class="py-2">
            <v-sheet rounded="lg" border>
              <ApiJobMoreInfo :itemID="item.id" :modifiedCount="item.modifiedCount" />
            </v-sheet>
          </td>
        </tr>
      </template>
    </ApiTableServer>

    <!-- 
          confirm cancel dialog
    -->
    <ConfirmDialog
      v-model="cancelDialog"
      title-key="job.cancel"
      message-key="job.cancel.confirm"
      ok-key="job.cancel"
      cancel-key="close"
      :args="{ title: cancelTitle }"
      @confirm="handleCancel"
    />

    <!-- 
          snackbar for notifications
    -->
    <v-snackbar v-model="snackbar" :color="snackbarColor" timeout="4000">{{ snackbarText }}</v-snackbar>
  </v-card>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import Api from '../api/api.js';
import ApiTableServer from './api.base.table.server.vue';
import ApiJobMoreInfo from './api.job.moreinfo.vue';
import ActionIcon from './base.action.icon.vue';
import ConfirmDialog from './base.confirm.dialog.vue';
import ComponentsUtils from './components.utils.js';
import { useAppStore } from '../stores/stores.js';
import { useI18n } from 'vue-i18n';
const { t, locale } = useI18n();

/**
 * props
 */
const tableServer = ref();
const details = null; // true for details column
const expand = true; // true for expand column

const app = useAppStore();
const read = app?.rolesPermissions?.jobs?.read || 0;
const write = app?.rolesPermissions?.jobs?.write || 0;

/**
 * fields
 */
const apiFields = {
  fields: ['jobType', 'title', 'state', 'percentage', 'createdTimestamp'], // the title with the message under it
  projectionFields: ['jobType', 'state', 'percentage', 'createdTimestamp', 'modifiedCount'],
  sortFields: ['jobType', 'state', 'percentage', 'createdTimestamp'], // not sorted: the newest first
  filterFields: ['_lang.title', 'jobType', '_lang.state', '_lang.message', 'createdTimestamp'],
};

const apiFn = {
  getAll: Api.getJobs,
  update: Api.updateJobState, // a cancel
};

/**
 * refresh: read the list again, when the user asks it
 */
const refreshCall = ComponentsUtils.useSingleCall(); // one refresh at a time

async function refresh() {
  await refreshCall.run(() => tableServer.value.refresh());
}

/**
 * the jobs in progress are read again every 5 s, until they end; the other rows do not change
 */
const UpdateInterval = 5 * 1000; // ms
let updateTimeoutID = null;
let isPageLeft = false;

async function updateJobsInProgress() {
  // 1. the jobs of the list that did not end; nothing is read while the page is hidden (another tab of the browser)
  const jobs = tableServer.value?.items || [];
  const jobsInProgress = jobs.filter(({ state }) => !ComponentsUtils.isJobEnded(state));
  if (jobsInProgress.length && !document.hidden) {
    const jobsIDs = jobsInProgress.map(({ id }) => id);
    await tableServer.value.refreshItems(jobsIDs);
  }

  // 2. the next time, after the end of this one
  startUpdateTimer();
}

function startUpdateTimer() {
  if (!isPageLeft) {
    updateTimeoutID = setTimeout(updateJobsInProgress, UpdateInterval);
  }
}

onMounted(startUpdateTimer);

onBeforeUnmount(() => {
  isPageLeft = true;
  clearTimeout(updateTimeoutID);
});

/**
 * cancel a job
 */
const cancelDialog = ref(false);
const cancelItem = ref(null); // the job of the dialog
const cancelTitle = computed(() => ComponentsUtils.getServerText(cancelItem.value, 'title', locale.value));
const cancelCalls = ComponentsUtils.useItemCalls(); // one cancel at a time per row

const snackbar = ref(false);
const snackbarText = ref('');
const snackbarColor = ref('');

function openCancel(item) {
  // a cancel of this row is in progress
  if (!write || cancelCalls.isInProgress(item.id)) {
    return;
  }

  cancelItem.value = item;
  cancelDialog.value = true;
}

/**
 * confirmed: the icon of the row shows the call; the snackbar tells the result (also that the job has ended after the list
 * was read), and the list is read again to show its state
 */
async function handleCancel() {
  const itemID = cancelItem.value.id;
  await cancelCalls.run(itemID, () => cancel(itemID));
}

async function cancel(itemID) {
  const payload = { state: 'cancelled' };
  const snackbarO = { ref: snackbar, text: snackbarText, color: snackbarColor };
  const texts = { successKey: 'job.cancel.success', conflictKey: 'job.cancel.ended' };
  await ComponentsUtils.Edit.update(apiFn, itemID, payload, snackbarO, t, texts);
  await tableServer.value.refresh();
}

/**
 * ApiTableServer event open details
 */
function openDetails(item) {
  // noop
}

/**
 * mounted
 */
function mounted() {}
</script>

<style scoped>
/* the columns of the list closer to each other, so the title has at least half of the table also in a small window (the
   tables inside an expanded row are not changed) */
.jobs > :deep(.v-data-table > .v-table__wrapper > table > thead > tr > th),
.jobs > :deep(.v-data-table > .v-table__wrapper > table > tbody > tr > td:not([colspan])) {
  padding-inline: 4px;
}
.jobs > :deep(.v-data-table > .v-table__wrapper > table > thead > tr > th:first-child),
.jobs > :deep(.v-data-table > .v-table__wrapper > table > tbody > tr > td:first-child:not([colspan])) {
  padding-inline-start: 16px;
}
</style>
