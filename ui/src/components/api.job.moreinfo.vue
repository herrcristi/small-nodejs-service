<template>
  <!--
        more info of a job: its inner jobs, each one followed by its own inner jobs (the same compact list as the more info
        of the other pages)
  -->
  <v-card v-if="read">
    <!-- 
        for details 
    -->
    <ApiDetails
      ref="detailsComponent"
      :itemID="props.itemID"
      :read="read"
      :apiFn="{
        get: Api.getJob,
      }"
      @loading="loading = $event"
      @nodatatext="nodatatext = $event"
      @item="onItemDetails($event)"
    ></ApiDetails>

    <v-card-text>
      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <ApiTableData
            title="job.parts"
            :items="innerJobs"
            :fields="innerJobsFields.fields"
            :sortFields="innerJobsFields.sortFields"
            :filterFields="innerJobsFields.filterFields"
            :read="read"
            :loading="loading && !innerJobs.length"
            :nodatatext="nodatatext"
          >
            <!-- 
              title: an inner job of another inner job is shown under it, to the right
            -->
            <template #item.title="{ item }">
              <div :class="{ 'ml-6': item.level > 1 }">
                {{ ComponentsUtils.getServerText(item, 'title', locale) }}
              </div>
            </template>
          </ApiTableData>
        </v-col>
      </v-row>
    </v-card-text>
  </v-card>
</template>

<script setup>
import { ref, watch } from 'vue';
import ApiDetails from './api.base.details.vue';
import ApiTableData from './api.base.table.data.vue';
import ComponentsUtils from './components.utils.js';
import Api from '../api/api.js';
import { useAppStore } from '../stores/stores.js';
import { useI18n } from 'vue-i18n';
const { locale } = useI18n();

/**
 * props
 */
const props = defineProps({
  itemID: { type: String, default: null },
  modifiedCount: { type: Number, default: 0 }, // of the job in the list: its inner jobs are read again when it changes
});

const detailsComponent = ref();
const loading = ref(false);
const nodatatext = ref('');

const app = useAppStore();
const read = app?.rolesPermissions?.jobs?.read || 0;

/**
 * the inner jobs, in their order (not sortable by the other fields: an inner job stays under its parent)
 */
const innerJobsFields = {
  fields: ['title', 'state', 'percentage', 'message'],
  sortFields: ['order'],
  filterFields: ['_lang.title', '_lang.state', '_lang.message'],
};
const innerJobs = ref([]);

/**
 * the inner jobs as rows, each one followed by its own inner jobs
 * e.g. [students, { ...groups, innerJobs: [names, members] }] -> students (level 1), groups (1), names (2), members (2)
 */
function getRows(jobs, level) {
  return jobs.flatMap((job) => {
    const nextRows = getRows(job.innerJobs || [], level + 1);
    return [{ ...job, level }, ...nextRows];
  });
}

/**
 * ApiDetails events after get details
 */
function onItemDetails(data) {
  // null: another item is loading
  const rows = getRows(data?.innerJobs || [], 1);
  innerJobs.value = rows.map((row, order) => ({ ...row, order }));
}

/**
 * the job changed in the list (its caller updated it, it was cancelled)
 */
watch(
  () => props.modifiedCount,
  () => detailsComponent.value?.refresh()
);
</script>

<style scoped></style>
