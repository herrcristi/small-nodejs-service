<template v-if="props.read || props.write">
  <!-- 
          table
    -->
  <v-data-table-server
    :headers="headers"
    :items="items"
    :items-length="totalItems"
    :page-text="pageText"
    :loading="loading"
    :search="filter"
    :no-data-text="nodatatext"
    @update:options="fetchAll"
    item-key="id"
    v-model="selectedItems"
    :show-select="props.select"
    @update:model="emit('update:modelValue', $event)"
    :show-expand="props.expand"
    :select-strategy="props.selectStrategy"
    :return-object="props.selectReturnObject"
    class="elevation-1"
    striped="even"
    items-per-page="50"
  >
    <!-- 
          top of the table, title + add + more + filter 
      -->
    <template v-slot:top>
      <slot name="top">
        <v-toolbar flat>
          <v-card-title class="d-flex justify-space-between">
            <slot name="top.title">
              {{ t(props.title) }}
            </slot>
          </v-card-title>

          <slot name="top.add">
            <v-btn
              class="me-2 left"
              color="primary"
              prepend-icon="mdi-plus"
              rounded="lg"
              text=""
              border
              :disabled="isCallInProgress()"
              :loading="isCallLoading(null)"
              @click="openAdd"
              v-if="props.write && props.apiFn?.create"
            ></v-btn>
          </slot>

          <!-- more actions of a page, after add -->
          <slot name="top.more"></slot>

          <v-toolbar-title> </v-toolbar-title>

          <slot name="top.filter">
            <v-text-field
              v-if="Array.isArray(props.filterFields)"
              v-model="filterInput"
              :label="t('filter')"
              class="me-2"
              rounded="lg"
              prepend-inner-icon="mdi-magnify"
              variant="outlined"
              hide-details
              single-line
              clearable
            ></v-text-field>
          </slot>
        </v-toolbar>
      </slot>
    </template>

    <!-- loading -->
    <template v-slot:loading>
      <slot name="loading">
        <v-skeleton-loader type="table-row@1"></v-skeleton-loader>
      </slot>
    </template>

    <!-- details column (icon) -->
    <template v-slot:item.details="{ item }">
      <slot name="item.details" :item="item">
        <v-btn v-if="props.details" icon small @click.stop="openDetails(item)" :title="t('details')">
          <v-icon color="primary" class="mr-2" size="small">mdi-information-outline</v-icon>
          <!-- <v-icon color="primary">mdi-chevron-right</v-icon> -->
        </v-btn>
      </slot>
    </template>

    <!-- name -->
    <template v-slot:item.name="{ item }">
      <slot name="item.name" :item="item"> {{ item.name }} </slot>
    </template>

    <!-- user.name -->
    <template v-slot:item.user.name="{ item }">
      <slot name="item.user.name" :item="item"> {{ item.user.name }} </slot>
    </template>

    <!-- status -->
    <template v-slot:item.status="{ item }">
      <slot name="item.status" :item="item">
        <div class="">
          <v-chip
            :color="ComponentUtils.getStatusColor(item.status)"
            :text="ComponentUtils.getStatusText(item, 'status', t, te, locale)"
            size="small"
            label
          ></v-chip>
        </div>
      </slot>
    </template>

    <!-- user.status -->
    <template v-slot:item.user.status="{ item }">
      <slot name="item.user.status" :item="item">
        <div class="">
          <v-chip
            :color="ComponentUtils.getStatusColor(item.user?.status)"
            :text="ComponentUtils.getStatusText(item, 'user.status', t, te, locale)"
            size="small"
            label
          ></v-chip>
        </div>
      </slot>
    </template>

    <!-- email -->
    <template v-slot:item.email="{ item }">
      <slot name="item.email" :item="item">
        {{ item.email }}
      </slot>
    </template>

    <!-- user.email -->
    <template v-slot:item.user.email="{ item }">
      <slot name="item.user.email" :item="item">
        {{ item.user?.email }}
      </slot>
    </template>

    <!-- severity -->
    <template v-slot:item.severity="{ item }">
      <slot name="item.severity" :item="item">
        <div class="">
          <v-chip
            :color="ComponentUtils.getSeverityColor(item.severity)"
            :text="ComponentUtils.getServerText(item, 'severity', locale)"
            class="text-uppercase"
            size="small"
            label
          ></v-chip>
        </div>
      </slot>
    </template>

    <!-- credits -->
    <template v-slot:item.credits="{ item }">
      <slot name="item.credits" :item="item">
        <div class="">{{ item.credits }}</div>
      </slot>
    </template>

    <!-- required -->
    <template v-slot:item.required="{ item }">
      <slot name="item.required" :item="item">
        <div class="">
          <v-chip
            :color="ComponentUtils.getRequiredColor(item.required)"
            :text="ComponentUtils.getServerText(item, 'required', locale)"
            size="small"
            label
          ></v-chip>
        </div>
      </slot>
    </template>

    <!-- message -->
    <template v-slot:item.message="{ item }">
      <slot name="item.message" :item="item">
        <div class="">
          {{ ComponentUtils.getServerText(item, 'message', locale) }}
        </div>
      </slot>
    </template>

    <!-- title: of a job, with its message -->
    <template v-slot:item.title="{ item }">
      <slot name="item.title" :item="item">
        <JobTitle :item="item" />
      </slot>
    </template>

    <!-- jobType -->
    <template v-slot:item.jobType="{ item }">
      <slot name="item.jobType" :item="item">
        <div class="">
          <v-chip color="indigo" :text="ComponentUtils.getJobTypeText(item.jobType, t, te)" size="small" label></v-chip>
        </div>
      </slot>
    </template>

    <!-- state -->
    <template v-slot:item.state="{ item }">
      <slot name="item.state" :item="item">
        <div class="">
          <v-chip
            :color="ComponentUtils.getJobStateColor(item.state)"
            :text="ComponentUtils.getStatusText(item, 'state', t, te, locale)"
            size="small"
            label
          ></v-chip>
        </div>
      </slot>
    </template>

    <!-- percentage -->
    <template v-slot:item.percentage="{ item }">
      <slot name="item.percentage" :item="item">
        <JobProgress :percentage="item.percentage" :state="item.state" />
      </slot>
    </template>

    <!-- address -->
    <template v-slot:item.address="{ item }">
      <slot name="item.address" :item="item">
        <div class="">
          {{ item.address }}
        </div>
      </slot>
    </template>

    <!-- createdTimestamp -->
    <template v-slot:item.createdTimestamp="{ item }">
      <slot name="item.createdTimestamp" :item="item">
        <Timestamp :timestamp="item.createdTimestamp" />
      </slot>
    </template>

    <!-- timestamp-->
    <template v-slot:item.timestamp="{ item }">
      <slot name="item.timestamp" :item="item">
        <div class="">{{ item.timestamp }}</div>
      </slot>
    </template>

    <!-- description -->
    <template v-slot:item.description="{ item }">
      <slot name="item.description" :item="item">
        <div class="">{{ item.description }}</div>
      </slot>
    </template>

    <!-- class.name -->
    <template v-slot:item.class.name="{ item }">
      <slot name="item.class.name" :item="item">
        <div class="">{{ item.class?.name }}</div>
      </slot>
    </template>

    <!-- frequency -->
    <template v-slot:item.frequency="{ item }">
      <slot name="item.frequency" :item="item">
        <div class="">{{ ComponentUtils.getServerText(item, 'frequency', locale) }}</div>
      </slot>
    </template>

    <!-- location.name -->
    <template v-slot:item.location.name="{ item }">
      <slot name="item.location.name" :item="item">
        <div class="">{{ item.location?.name }}</div>
      </slot>
    </template>

    <!-- location.address -->
    <template v-slot:item.location.address="{ item }">
      <slot name="item.location.address" :item="item">
        <div class="">{{ item.location?.address }}</div>
      </slot>
    </template>

    <!-- expand -->
    <template v-slot:item.data-table-expand="{ internalItem, isExpanded, toggleExpand }">
      <slot
        name="item.data-table-expand"
        :internalItem="internalItem"
        :isExpanded="isExpanded"
        :toggleExpand="toggleExpand"
      >
        <v-btn
          :append-icon="isExpanded(internalItem) ? 'mdi-chevron-up' : 'mdi-chevron-down'"
          :text="isExpanded(internalItem) ? t('collapse') : t('more.info')"
          class="text-none"
          color="medium-emphasis"
          size="small"
          variant="text"
          width="105"
          border
          slim
          @click="toggleExpand(internalItem)"
        ></v-btn>
      </slot>
    </template>

    <template v-slot:expanded-row="{ columns, item }">
      <slot name="expanded-row" :item="item" :columns="columns">
        <tr>
          <td :colspan="columns.length" class="py-2">
            <v-sheet rounded="lg" border>
              <!-- Default content if no slot is provided -->
            </v-sheet>
          </td>
        </tr>
      </slot>
    </template>

    <!-- the header of the actions: the delete buttons are shown on demand (no accidental delete) -->
    <template v-slot:header.actions="{ column }">
      <!-- the icon to the right of the title, on the same line (the column grows to fit both) -->
      <div class="d-flex align-center flex-nowrap">
        <span class="me-1 text-no-wrap">{{ column.title }}</span>
        <ShowDelete v-if="hasDelete" v-model="showDelete" icon-only />
      </div>
    </template>

    <!-- actions -->
    <template #item.actions="{ item }">
      <slot name="item.actions" :item="item" :deleteCalls="deleteCalls" :showDelete="showDelete">
        <!-- the actions of a page, before the default ones -->
        <slot name="item.actions.more" :item="item" />
        <ActionIcon
          v-if="props.write && props.apiFn?.update"
          class="mr-2"
          icon="mdi-pencil"
          :title="t('edit')"
          :disabled="isCallInProgress()"
          :loading="isCallLoading(item.id)"
          @click="openEdit(item)"
        />
        <ActionIcon
          v-if="hasDelete && showDelete"
          icon="mdi-delete"
          :title="t('delete')"
          :disabled="deleteCalls.isInProgress(item.id)"
          :loading="deleteCalls.isLoading(item.id)"
          @click="confirmDelete(item.id)"
        />
      </slot>
    </template>
  </v-data-table-server>

  <!-- Confirm delete dialog -->
  <ConfirmDialog
    :model-value="confirmDeleteDialog"
    @update:modelValue="confirmDeleteDialog = $event"
    @confirm="doDelete"
    @cancel="cancelDelete"
    title-key="delete"
    :message-key="deleteMessageKey"
    ok-key="delete"
    cancel-key="cancel"
    :args="{}"
  />

  <!-- 
      snackbar for notifications
    -->
  <v-snackbar v-model="snackbar" :color="snackbarColor" timeout="4000">{{ snackbarText }}</v-snackbar>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import ConfirmDialog from './base.confirm.dialog.vue';
import ActionIcon from './base.action.icon.vue';
import ShowDelete from './base.show.delete.vue';
import JobProgress from './base.job.progress.vue';
import JobTitle from './base.job.title.vue';
import Timestamp from './base.timestamp.vue';
import ComponentUtils from './components.utils.js';
import { useI18n } from 'vue-i18n';
const { t, te, locale } = useI18n();

/**
 * state
 */
const props = defineProps({
  title: { type: String, default: null },
  fields: { type: Array, default: [] },
  sortFields: { type: Array, default: [] },
  projectionFields: { type: Array, default: null },
  filterFields: { type: Array, default: null },

  read: { type: [Boolean, Number], default: null },
  write: { type: [Boolean, Number], default: null },
  details: { type: [Boolean, Number], default: null },
  select: { type: [Boolean], default: null },
  modelValue: { type: Array, default: [] },
  expand: { type: [Boolean], default: null },
  selectStrategy: { type: [String], default: 'page' }, // single, page, all
  selectReturnObject: { type: [Boolean], default: false }, // default is to return ids since not all objects can be retreived on edit

  apiFn: { type: Object, default: {} }, // getAll, getAllParams, delete

  // the message of the confirmation of a delete (a stronger warning when it deletes more than the row: a school)
  deleteMessageKey: { type: String, default: 'delete_confirm' },

  // the call of the parent started from this table (ComponentsUtils.useSingleCall: an add, itemID null, or the edit of
  // a row): while it is in progress the add and edit buttons are disabled, and the one that started it shows a spinner
  call: { type: Object, default: null },
});

/**
 * table server
 */
const items = ref([]);
const totalItems = ref(0);
const moreThanCount = ref(false); // the list has more objects than it counted (meta.moreThanCount): "1-50 of 1000+"
const filter = ref(''); // the search of the table (a change loads the list)
const filterInput = ref(''); // the text of the filter field
const loading = ref(true);
const nodatatext = ref('');

// the list calls: only the answer of the latest one is shown
const listCalls = ComponentUtils.useLatestCall();

/**
 * the text of the footer: "1-50 of 1000+" when there are more objects than counted (the count stops at 1000, or at
 * the end of the page asked), otherwise the one of Vuetify ("1-50 of 37")
 */
const pageText = computed(() => {
  if (!moreThanCount.value) {
    return '$vuetify.dataFooter.pageText';
  }

  const { page, itemsPerPage } = lastRequestParams.value;
  const start = itemsPerPage > 0 ? (page - 1) * itemsPerPage + 1 : 1;
  const stop = start + items.value.length - 1;
  return t('table.pageText.more', { start, stop, count: totalItems.value - 1 });
});

// the filter is searched after a pause in typing (one request, not one per key)
const FilterDelay = 300; // ms
let filterTimeoutID = null;
watch(filterInput, (value) => {
  clearTimeout(filterTimeoutID);
  filterTimeoutID = setTimeout(() => {
    filter.value = value || '';
  }, FilterDelay);
});
onBeforeUnmount(() => clearTimeout(filterTimeoutID));

// another language (the flag at the top): a search of a translated field (_lang.status) is in the text of the language
// shown, so the list is searched again
watch(locale, async () => {
  if (filter.value) {
    await fetchAll(lastRequestParams.value);
  }
});

/**
 * delete
 */
const confirmDeleteDialog = ref(false);
const toDeleteID = ref(null);
const lastRequestParams = ref({});
const deleteCalls = ComponentUtils.useItemCalls(); // one delete at a time per row (doDelete)
const hasDelete = computed(() => !!(props.write && props.apiFn?.delete)); // the rows can be deleted
const showDelete = ref(false); // the delete buttons are hidden until the user asks for them (ShowDelete)

/**
 * snackbar
 */
const snackbar = ref(false);
const snackbarText = ref('');
const snackbarColor = ref('');

/**
 * emit
 */
const emit = defineEmits(['addItem', 'editItem', 'deleteItem', 'detailsItem', 'update:modelValue']);

/**
 * model-value selectedItems
 */
const selectedItems = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

/**
 * headers
 */
const headers = computed(() => {
  const options = {
    actions: props.write && (props.apiFn.update || props.apiFn.delete),
    details: props.details,
  };
  return ComponentUtils.getHeaders(props.fields, props.sortFields, options, t);
});

/**
 * the fields that are read of each row, with the translations in the language of the UI
 */
function getProjection() {
  const languages = ComponentUtils.getServerLanguages(locale.value);
  return `id,${languages},` + props.projectionFields;
}

/**
 * get all
 * only the latest request is shown: the answer of an older one (an older filter, page or sort) is dropped, also
 * when it arrives last
 */
async function fetchAll({ page = 1, itemsPerPage = 50, sortBy = [] } = {}) {
  lastRequestParams.value = { page, itemsPerPage, sortBy };
  const callNumber = listCalls.next();

  let timeoutID = setTimeout(() => {
    loading.value = true;
  }, ComponentUtils.LoadingDelay); // the loader only when the list takes long

  try {
    const start = (page - 1) * itemsPerPage;
    let params = {
      skip: start,
      limit: itemsPerPage,
    };

    // projection
    if (props.projectionFields) {
      params.projection = getProjection();
    }

    // filtering
    // the text is found as it is (c++ is not a pattern) and with and without diacritics (a: a ă â); a translated field
    // (_lang.status) in the language of the UI, as it is shown
    if (filter.value && Array.isArray(props.filterFields)) {
      const searchFields = ComponentUtils.getSearchFields(props.filterFields, locale.value);
      params['' + searchFields] = `/${ComponentUtils.getSearchPattern(filter.value)}/i`;
    }

    // sorting
    if (sortBy.length) {
      params.sort = '';
      sortBy.forEach((s) => {
        params.sort += `${s.order === 'desc' ? `-${s.key}` : s.key},`;
      });
      params.sort = params.sort.slice(0, -1);
    }

    // additional params
    if (props.apiFn.getAllParams) {
      Object.assign(params, props.apiFn.getAllParams);
    }

    // call
    const query = new URLSearchParams(params).toString();
    const response = await props.apiFn.getAll(query);

    // a newer request was sent: its answer is the one to show
    if (!listCalls.isLatest(callNumber)) {
      return;
    }

    // response
    // the count stops at 1000 (meta.moreThanCount: there are more); past it the page itself tells the rest: a page that
    // is not full is the last one (its total is known), a full one may have more after it (one more, so the next page
    // can be asked), e.g. skip 2000, 50 rows -> 2051 ("2001-2050 of 2050+"); skip 2000, 37 rows -> 2037
    const meta = response.data?.meta || {};
    const rows = response.data?.data || [];
    const end = start + rows.length;
    const isFullPage = rows.length === itemsPerPage;
    moreThanCount.value = !!meta.moreThanCount && (isFullPage || end <= meta.count);
    totalItems.value = moreThanCount.value ? Math.max(meta.count, end) + 1 : Math.max(meta.count || 0, end);
    items.value = response.data?.data || [];
    nodatatext.value = '';
  } catch (e) {
    console.error('Error fetching all', e);

    // a newer request was sent: its answer is the one to show
    if (!listCalls.isLatest(callNumber)) {
      return;
    }

    const errText = ComponentUtils.getErrorText(e, t);
    nodatatext.value = errText;
    totalItems.value = 0;
    moreThanCount.value = false;
    items.value = [];

    snackbarText.value = (t('fetch.error') || 'Error fetching') + ' - ' + errText;
    snackbarColor.value = 'error';
    snackbar.value = true;
  } finally {
    clearTimeout(timeoutID);

    // the loader stays while the latest request runs
    if (listCalls.isLatest(callNumber)) {
      loading.value = false;
    }
  }
}

/**
 * the call of the parent (an add, an edit): in progress, the add and edit buttons are disabled (one call at a time);
 * loading (it takes long), the button that started it shows a spinner
 */
function isCallInProgress() {
  return !!props.call?.inProgress;
}
function isCallLoading(itemID) {
  return !!props.call?.loading && props.call.itemID === itemID;
}

/**
 * delete
 */
function confirmDelete(itemID) {
  // a delete of this row is in progress
  if (deleteCalls.isInProgress(itemID)) {
    return;
  }

  toDeleteID.value = itemID;
  confirmDeleteDialog.value = true;
}
function cancelDelete() {
  toDeleteID.value = null;
  confirmDeleteDialog.value = false;
}
/**
 * confirmed: the confirmation closes at once, and the delete icon of the row shows the call (disabled, a spinner when
 * it takes long) until the answer; the snackbar tells the result. A row is deleted once: a second confirmation of the
 * same row while its delete is in progress sends nothing
 */
async function doDelete() {
  const itemID = toDeleteID.value;
  toDeleteID.value = null;
  confirmDeleteDialog.value = false;
  if (!itemID) {
    return;
  }

  await deleteCalls.run(itemID, () => del(itemID));
}

async function del(itemID) {
  try {
    await props.apiFn.delete(itemID);

    snackbarText.value = t('delete.success') || 'Deleted';
    snackbarColor.value = 'success';
    snackbar.value = true;

    emit('deleteItem', itemID);

    await fetchAll(lastRequestParams.value);
  } catch (e) {
    console.error('Error deleting:', e);
    const errText = ComponentUtils.getErrorText(e, t);

    snackbarText.value = (t('delete.error') || 'Error deleting') + ' - ' + errText;
    snackbarColor.value = 'error';
    snackbar.value = true;
  }
}

/**
 * open add dialog
 */
function openAdd() {
  // not while a call of the parent is in progress
  if (!props.write || isCallInProgress()) {
    return;
  }

  emit('addItem');
}

/**
 * open edit dialog
 */
function openEdit(item) {
  // not while a call of the parent is in progress
  if (!props.write || isCallInProgress()) {
    return;
  }

  emit('editItem', item);
}

/**
 * select details
 */
function openDetails(item) {
  emit('detailsItem', item);
}

/**
 * mounted
 */
function mounted() {}

/**
 * refresh
 */
async function refresh() {
  await fetchAll(lastRequestParams.value);
}

/**
 * refresh only some rows of the list, in their places; the other rows stay as they are
 * itemsIDs: their ids
 * nothing is shown while it reads, or when it fails: the parent does it regularly (the jobs in progress)
 */
async function refreshItems(itemsIDs) {
  const callNumber = listCalls.getLatest();

  try {
    const params = { id: itemsIDs.join(','), limit: itemsIDs.length };
    if (props.projectionFields) {
      params.projection = getProjection();
    }

    const query = new URLSearchParams(params).toString();
    const response = await props.apiFn.getAll(query);

    // the list was read again meanwhile: its rows are newer
    if (!listCalls.isLatest(callNumber)) {
      return;
    }

    const rows = new Map((response.data?.data || []).map((row) => [row.id, row]));
    items.value = items.value.map((item) => rows.get(item.id) || item);
  } catch (e) {
    console.error('Error refreshing some rows', e);
  }
}

/**
 * expose
 */
defineExpose({ items, refresh, refreshItems, confirmDelete });
</script>

<style scoped>
/* component styles */
</style>
