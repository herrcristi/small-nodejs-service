<template>
  <!--
      resync the references of a school: the names of its users, classes, groups, ... kept in other objects, that did not
      get a change (it is also done regularly by the server). The work goes on in background, with a job (the page Jobs)
  -->
  <ActionIcon
    icon="mdi-sync"
    :title="t('school.resync')"
    :disabled="props.disabled || resyncCall.inProgress"
    :loading="resyncCall.loading"
    @click="confirmResync = true"
  />

  <ConfirmDialog
    v-model="confirmResync"
    titleKey="school.resync"
    messageKey="school.resync.confirm"
    :args="{ school: props.schoolName }"
    okKey="school.resync.start"
    okColor="primary"
    @confirm="handleResync"
  />

  <v-snackbar v-model="snackbar" :color="snackbarColor" timeout="4000">{{ snackbarText }}</v-snackbar>
</template>

<script setup>
import { ref } from 'vue';
import Api from '../api/api.js';
import ActionIcon from './base.action.icon.vue';
import ConfirmDialog from './base.confirm.dialog.vue';
import ComponentsUtils from './components.utils.js';
import { useI18n } from 'vue-i18n';
const { t } = useI18n();

/**
 * props
 */
const props = defineProps({
  schoolID: { type: String, required: true },
  schoolName: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});

const confirmResync = ref(false);
const resyncCall = ComponentsUtils.useSingleCall(); // one start at a time

const snackbar = ref(false);
const snackbarText = ref('');
const snackbarColor = ref('');

/**
 * show a message
 */
function showMessage(text, color) {
  snackbarText.value = text;
  snackbarColor.value = color;
  snackbar.value = true;
}

/**
 * start the resync: the answer comes before the work (refused while a resync of the school is in progress)
 */
async function handleResync() {
  await resyncCall.run(startResync);
}

async function startResync() {
  try {
    await Api.resyncSchool(props.schoolID);
    showMessage(t('school.resync.success'), 'success');
  } catch (e) {
    console.error('Error starting the resync of the school', e);
    const errText = ComponentsUtils.getErrorText(e, t);
    showMessage(`${t('school.resync.error')} - ${errText}`, 'error');
  }
}
</script>
