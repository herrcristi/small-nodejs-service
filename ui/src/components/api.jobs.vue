<template>
  <v-card v-if="read || write">
    <!-- 
          the jobs of the school: the progress of the long works done by the services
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
        cancel, for a job that did not end
      -->
      <template #item.actions="{ item }">
        <ActionIcon
          v-if="write && !ComponentsUtils.isJobEnded(item.state)"
          icon="mdi-cancel"
          :title="t('job.cancel')"
          :disabled="cancelCalls.isInProgress(item.id)"
          :loading="cancelCalls.isLoading(item.id)"
          @click="openCancel(item)"
        />
      </template>

      <!-- 
        more info: the inner jobs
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
import { ref, computed, onBeforeUnmount } from 'vue';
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
  fields: ['title', 'jobType', 'state', 'percentage', 'message', 'createdTimestamp'],
  projectionFields: ['jobType', 'state', 'percentage', 'createdTimestamp', 'modifiedCount'],
  sortFields: ['jobType', 'state', 'percentage', 'createdTimestamp'],
  filterFields: ['_lang.title', 'jobType', '_lang.state', '_lang.message', 'createdTimestamp'],
};

const apiFn = {
  getAll: getJobs,
  update: Api.updateJobState, // a cancel
};

/**
 * the list, read again every RefreshDelay while it shows a job that did not end (a hidden page asks nothing); a read that
 * fails stops it: the snackbar tells why, the rows stay
 */
const RefreshDelay = 5000; // ms, after the last answer
let refreshTimeoutID = null;

async function getJobs(params) {
  const response = await Api.getJobs(params);

  clearTimeout(refreshTimeoutID);
  const jobs = response.data?.data || [];
  if (jobs.some((job) => !ComponentsUtils.isJobEnded(job.state))) {
    refreshTimeoutID = setTimeout(refreshJobs, RefreshDelay);
  }
  return response;
}

async function refreshJobs() {
  if (document.hidden) {
    refreshTimeoutID = setTimeout(refreshJobs, RefreshDelay);
    return;
  }
  await tableServer.value?.refresh({ isBackground: true });
}

onBeforeUnmount(() => clearTimeout(refreshTimeoutID));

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
 * confirmed: the icon of the row shows the call; the snackbar tells the result (a job that ended meanwhile is refused), and
 * the list is read again to show its state
 */
async function handleCancel() {
  const itemID = cancelItem.value.id;
  await cancelCalls.run(itemID, () => cancel(itemID));
}

async function cancel(itemID) {
  const payload = { state: 'cancelled' };
  const snackbarO = { ref: snackbar, text: snackbarText, color: snackbarColor };
  await ComponentsUtils.Edit.update(apiFn, itemID, payload, snackbarO, t, { successKey: 'job.cancel.success' });
  await tableServer.value?.refresh({ isBackground: true });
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
/* component styles */
</style>
