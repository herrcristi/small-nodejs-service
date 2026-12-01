<template>
  <!--
        the document of an agreement in a dialog, with its version and its date: its blocks (headings, paragraphs, lists)
        are shown as text, never as html; it is read when it opens, and again when the language of the UI changes
  -->
  <v-dialog :model-value="!!agreement" max-width="860px" scrollable @update:model-value="onOpen">
    <v-card v-if="agreement">
      <v-card-title class="text-wrap">{{ agreement.title }}</v-card-title>
      <v-card-subtitle>{{ t('agreements.version', agreement) }}</v-card-subtitle>
      <v-progress-linear v-if="loading" indeterminate color="primary" />
      <v-divider v-else />

      <v-card-text>
        <v-alert v-if="error" type="error" density="compact">{{ t('agreements.load.error') }}</v-alert>
        <template v-for="(block, i) in blocks" :key="i">
          <h3 v-if="block.type === 'h2'" class="text-subtitle-1 font-weight-bold mt-4 mb-2">{{ block.text }}</h3>
          <p v-else-if="block.type === 'p'" class="mb-3">{{ block.text }}</p>
          <ul v-else-if="block.type === 'ul'" class="mb-3 ps-6">
            <li v-for="(item, j) in block.items" :key="j" class="mb-1">{{ item }}</li>
          </ul>
        </template>
      </v-card-text>

      <v-divider />
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="emit('close')">{{ t('close') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import Api from '../api/api.js';
import ComponentsUtils from './components.utils.js';
const { t, locale } = useI18n();

/**
 * props: the agreement to show ({ name, version, date, title }), none: the dialog is closed
 */
const props = defineProps({
  agreement: { type: Object, default: null },
});
const emit = defineEmits(['close']);

const blocks = ref([]);
const loading = ref(false);
const error = ref(false);
const latestCall = ComponentsUtils.useLatestCall(); // a late answer (another document, another language) is dropped

/**
 * read the document that is open (the title is the heading of the dialog: it is not repeated)
 */
async function load() {
  const number = latestCall.next();
  blocks.value = [];
  error.value = false;
  loading.value = false;

  const name = props.agreement?.name;
  if (!name) {
    return;
  }

  const timeoutID = setTimeout(() => {
    loading.value = latestCall.isLatest(number);
  }, ComponentsUtils.LoadingDelay);
  try {
    const response = await Api.getAgreement(name);
    if (latestCall.isLatest(number)) {
      const all = response.data?.blocks || [];
      blocks.value = all.filter((block) => block.type !== 'h1');
    }
  } catch (e) {
    console.error('The document could not be loaded', e);
    if (latestCall.isLatest(number)) {
      error.value = true;
    }
  } finally {
    clearTimeout(timeoutID);
    if (latestCall.isLatest(number)) {
      loading.value = false;
    }
  }
}
watch([() => props.agreement?.name, locale], load);

function onOpen(open) {
  if (!open) {
    emit('close');
  }
}
</script>
