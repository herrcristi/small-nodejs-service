<template>
  <v-card v-if="read || write">
    <!-- 
        for details 
    -->
    <ApiDetails
      ref="detailsComponent"
      :itemID="props.itemID"
      :read="read"
      :apiFn="{
        get: Api.getSchedule,
      }"
      @loading="loading = $event"
      @nodatatext="nodatatext = $event"
      @item="onItemDetails($event)"
    ></ApiDetails>

    <v-card-text>
      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
              field classes 
         -->
          <ApiRefClasses
            ref="fieldDetailsClassesComponent"
            :titleAdd="itemDetails.name"
            :items="fieldClasses"
            :apiFn="{}"
            :type="type"
            :read="read"
            :write="false"
            :loading="loading"
            :nodatatext="nodatatext"
          >
          </ApiRefClasses>
        </v-col>
      </v-row>

      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
              field professors 
          -->
          <ApiRefProfessors
            ref="fieldDetailsProfessorsComponent"
            place="schedules.professors"
            :titleAdd="itemDetails.name"
            :items="fieldProfessors"
            :apiFn="{
              getAllParams: { 'classes.id': itemDetails.class?.id },
              updateField: updateFieldProfessors,
              deleteField: deleteFieldProfessor,
            }"
            :type="type"
            :read="read"
            :write="write"
            :loading="loading"
            :nodatatext="nodatatext"
          >
          </ApiRefProfessors>
        </v-col>
      </v-row>

      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
              field (inner) schedules 
          -->
          <ApiRefInnerSchedules
            ref="fieldDetailsInnerSchedulesComponent"
            title="schedules"
            :titleAdd="itemDetails.name"
            :items="fieldInnerSchedules"
            :apiFn="{
              addField: addFieldInnerSchedule,
              updateField: updateFieldInnerSchedules,
              deleteField: deleteFieldInnerSchedule,
            }"
            :type="type"
            :read="read"
            :write="write"
            :loading="loading"
            :nodatatext="nodatatext"
          >
          </ApiRefInnerSchedules>
        </v-col>
      </v-row>

      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
              field groups 
          -->
          <ApiRefGroups
            ref="fieldDetailsGroupsComponent"
            :titleAdd="itemDetails.name"
            :items="fieldGroups"
            :apiFn="{
              updateField: updateFieldGroups,
              deleteField: deleteFieldGroup,
            }"
            :type="type"
            :read="read"
            :write="write"
            :loading="loading"
            :nodatatext="nodatatext"
          >
          </ApiRefGroups>
        </v-col>
      </v-row>

      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
              field students from groups
          -->
          <ApiRefStudents
            ref="fieldDetailsGroupsStudentsComponent"
            place="groups.students"
            title="schedules.groups.students"
            :titleAdd="itemDetails.name"
            :items="fieldGroupsStudents"
            :apiFn="{}"
            :type="type"
            :read="read"
            :write="false"
            :loading="loading"
            :nodatatext="groupsStudentsText || nodatatext"
          >
          </ApiRefStudents>
        </v-col>
      </v-row>

      <v-row class="d-flex justify-end">
        <v-col cols="12" md="10">
          <!-- 
            field students extra
          -->
          <ApiRefStudents
            ref="fieldDetailsExtraStudentsComponent"
            place="schedules.students"
            title="schedules.extra.students"
            :titleAdd="itemDetails.name"
            :items="fieldExtraStudents"
            :apiFn="{
              // all the students of the school can be added (not only the ones of the class of the schedule)
              updateField: updateFieldExtraStudents,
              deleteField: deleteFieldExtraStudent,
            }"
            :type="type"
            :read="read"
            :write="write"
            :loading="loading"
            :nodatatext="nodatatext"
          >
          </ApiRefStudents>
        </v-col>
      </v-row>
    </v-card-text>
  </v-card>
</template>

<script setup>
import { ref } from 'vue';
import ApiDetails from './api.base.details.vue';
import ApiRefClasses from './api.references.classes.vue';
import ApiRefGroups from './api.references.groups.vue';
import ApiRefStudents from './api.references.students.vue';
import ApiRefProfessors from './api.references.professors.vue';
import ApiRefInnerSchedules from './api.references.innerschedules.vue';
import ComponentsUtils from './components.utils.js';
import Api from '../api/api.js';
import { useAppStore } from '../stores/stores.js';
import { useI18n } from 'vue-i18n';
const { t } = useI18n();

/**
 * props
 */
const props = defineProps({
  itemID: { type: String, default: null },
  type: { type: String, default: 'v-table' }, // v-table, v-chip, v-card
});

const detailsComponent = ref();
const itemDetails = ref({});
const loading = ref(false);
const nodatatext = ref('');

const app = useAppStore();
const read = app?.rolesPermissions?.schedules?.read || 0;
const write = app?.rolesPermissions?.schedules?.write || 0;

/**
 * fields
 */
const fieldDetailsClassesComponent = ref();
const fieldClasses = ref([]);

const fieldDetailsInnerSchedulesComponent = ref();
const fieldInnerSchedules = ref([]);

const fieldDetailsGroupsComponent = ref();
const fieldGroups = ref([]);

const fieldDetailsProfessorsComponent = ref();
const fieldProfessors = ref([]);

const fieldDetailsGroupsStudentsComponent = ref();
const fieldGroupsStudents = ref([]);
const groupsStudentsText = ref(''); // why they could not be read
const groupsStudentsCalls = ComponentsUtils.useLatestCall(); // only the answer of the latest call is shown

const fieldDetailsExtraStudentsComponent = ref();
const fieldExtraStudents = ref([]);

/**
 * ApiDetails events after get details
 */
async function onItemDetails(data) {
  // the new details replace the old ones (a field missing in the answer is not kept); null: another item is loading
  itemDetails.value = { ...data };

  fieldClasses.value = itemDetails.value.class ? [itemDetails.value.class] : [];
  fieldProfessors.value = itemDetails.value.professors || [];
  fieldInnerSchedules.value = itemDetails.value.schedules || [];

  fieldGroups.value = itemDetails.value.groups || [];
  fieldExtraStudents.value = itemDetails.value.students || [];

  // the schedule does not have the students of its groups
  await fetchGroupsStudents();
}

/**
 * get the students of the groups of the schedule: they are read with the groups
 */
async function fetchGroupsStudents() {
  const callNumber = groupsStudentsCalls.next();
  fieldGroupsStudents.value = [];
  groupsStudentsText.value = '';

  const groupsIDs = fieldGroups.value.map((group) => group.id);
  if (!groupsIDs.length) {
    return;
  }

  try {
    // example: id=group1,group2&projection=id,students
    const params = new URLSearchParams({ id: groupsIDs.join(','), projection: 'id,students' });
    const resp = await Api.getGroups(params.toString());

    // an older request (another schedule was opened, or its groups were changed): dropped
    if (groupsStudentsCalls.isLatest(callNumber)) {
      fieldGroupsStudents.value = getGroupsStudents(resp.data?.data || []);
    }
  } catch (e) {
    console.error('Error fetching the students of the groups:', e);

    if (groupsStudentsCalls.isLatest(callNumber)) {
      groupsStudentsText.value = ComponentsUtils.getErrorText(e, t);
    }
  }
}

function getGroupsStudents(groups) {
  let students = [];
  groups.forEach((group) => students.push(...(group.students || [])));

  // eliminate duplicates
  let studentsIDs = new Set(students.map((item) => item.id));
  let uniqueStudents = [];
  for (const student of students) {
    if (studentsIDs.has(student.id)) {
      uniqueStudents.push(student);
      studentsIDs.delete(student.id);
    }
  }

  return uniqueStudents;
}

/**
 * ApiFieldDetails calling inner schedules addField / deleteField / updateField
 */
async function addFieldInnerSchedule(data) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleInnerSchedules(props.itemID, [data], null);

  // refresh
  await detailsComponent.value.refresh();
}

async function deleteFieldInnerSchedule(innerScheduleID) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleInnerSchedules(props.itemID, [], [innerScheduleID]);

  // refresh
  await detailsComponent.value.refresh();
}

async function updateFieldInnerSchedules(innerScheduleID, payload) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleInnerSchedules(props.itemID, [payload], [innerScheduleID]);

  // refresh
  await detailsComponent.value.refresh();
}

/**
 * * ApiFieldDetails calling groups: deleteField / updateField
 */
async function deleteFieldGroup(groupID) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleGroups(props.itemID, [], [groupID]);

  // no need for server call
  fieldGroups.value = fieldGroups.value.filter((item) => item.id !== groupID);
  await fetchGroupsStudents();
}

async function updateFieldGroups(newIDs, removeIDs) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleGroups(props.itemID, newIDs, removeIDs);

  // refresh
  await detailsComponent.value.refresh();
}

/**
 * ApiFieldDetails calling professors: deleteField / updateField
 */
async function deleteFieldProfessor(professorID) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleProfessors(props.itemID, [], [professorID]);

  // no need for server call
  fieldProfessors.value = fieldProfessors.value.filter((item) => item.id !== professorID);
}

async function updateFieldProfessors(newIDs, removeIDs) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleProfessors(props.itemID, newIDs, removeIDs);

  // refresh
  await detailsComponent.value.refresh();
}

/**
 * ApiFieldDetails calling extra students: deleteField / updateField
 */
async function deleteFieldExtraStudent(studentID) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleStudents(props.itemID, [], [studentID]);

  // no need for server call
  fieldExtraStudents.value = fieldExtraStudents.value.filter((item) => item.id !== studentID);
}

async function updateFieldExtraStudents(newIDs, removeIDs) {
  // if fail will throw error and be catch in ApiFieldDetails
  await Api.updateScheduleStudents(props.itemID, newIDs, removeIDs);

  // refresh
  await detailsComponent.value.refresh();
}

/**
 * clear
 */
async function clear() {
  await fieldDetailsClassesComponent.value.clear();
  fieldClasses.value = [];

  await fieldDetailsInnerSchedulesComponent.value.clear();
  fieldInnerSchedules.value = [];

  await fieldDetailsGroupsComponent.value.clear();
  fieldGroups.value = [];

  await fieldDetailsProfessorsComponent.value.clear();
  fieldProfessors.value = [];

  await fieldDetailsGroupsStudentsComponent.value.clear();
  fieldGroupsStudents.value = [];

  await fieldDetailsExtraStudentsComponent.value.clear();
  fieldExtraStudents.value = [];
}

/**
 * expose
 */
defineExpose({ clear });
</script>

<style scoped></style>
