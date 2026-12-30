<template>
  <!--
        more info of a job: who created it, its last update, then its inner jobs; an inner job that has its own inner jobs (a school,
        in the resync of all the schools) shows them when it is expanded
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
          <v-sheet class="mb-4" rounded="lg" border>
            <key-value :items="jobInfo" :loading="loading && !job"></key-value>
          </v-sheet>

          <ApiTableData
            title="job.parts"
            :items="innerJobs"
            :fields="innerJobsFields.fields"
            :sortFields="innerJobsFields.sortFields"
            :filterFields="innerJobsFields.filterFields"
            :read="read"
            :loading="loading && !innerJobs.length"
            :nodatatext="nodatatext"
            :expand="hasDetails"
          >
            <!-- 
              the inner jobs of an inner job
            -->
            <template v-slot:expanded-row="{ item, columns }">
              <tr>
                <td :colspan="columns.length" class="py-2">
                  <v-sheet class="ml-6" rounded="lg" border>
                    <ApiTableData
                      title="job.parts"
                      :items="item.innerJobs"
                      :fields="innerJobsFields.fields"
                      :sortFields="innerJobsFields.sortFields"
                      :read="read"
                      :nodatatext="t('job.parts.none')"
                    />
                  </v-sheet>
                </td>
              </tr>
            </template>
          </ApiTableData>
        </v-col>
      </v-row>
    </v-card-text>
  </v-card>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import ApiDetails from './api.base.details.vue';
import ApiTableData from './api.base.table.data.vue';
import KeyValue from './base.keyvalue.vue';
import ComponentsUtils from './components.utils.js';
import Api from '../api/api.js';
import { useAppStore } from '../stores/stores.js';
import { useI18n } from 'vue-i18n';
const { t, te } = useI18n();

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
 * the job: what is not in the list
 */
const job = ref(null);
const jobInfo = computed(() => [
  { key: 'job.user', value: ComponentsUtils.getJobUserText(job.value?.user, t, te), translate: true },
  { key: 'job.updated', value: job.value?.lastModifiedTimestamp, translate: true },
]);

/**
 * the inner jobs, in their order
 */
const innerJobsFields = {
  fields: ['title', 'state', 'percentage'], // the title with the message under it
  sortFields: ['order'],
  filterFields: ['_lang.title', '_lang.state', '_lang.message'],
};
const innerJobs = ref([]);
const hasDetails = computed(() => innerJobs.value.some((innerJob) => innerJob.innerJobs.length > 0));

/**
 * the inner jobs as rows, with their order, and the same for their own inner jobs
 * e.g. [north, south] -> [{ ...north, order: 0, innerJobs: [users, students] }, { ...south, order: 1, innerJobs: [users] }]
 */
function getRows(jobs = []) {
  return jobs.map((innerJob, order) => ({ ...innerJob, order, innerJobs: getRows(innerJob.innerJobs) }));
}

/**
 * ApiDetails events after get details
 */
function onItemDetails(data) {
  // null: another item is loading
  job.value = data;
  innerJobs.value = getRows(data?.innerJobs);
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
