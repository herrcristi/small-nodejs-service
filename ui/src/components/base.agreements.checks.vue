<template>
  <!--
        the agreements to accept, one checkbox each, all required (the end user license agreement, the terms and
        conditions, the privacy policy), with the version and the date of its document, that opens from its link; the
        value (v-model) is the versions when all are checked ({ eula, terms, privacy }), null otherwise
  -->
  <div>
    <v-alert v-if="error" type="error" density="compact" class="mb-2">{{ t('agreements.load.error') }}</v-alert>

    <v-checkbox
      v-for="agreement in agreements"
      :key="agreement.name"
      v-model="checked[agreement.name]"
      :rules="[requiredRule]"
      color="primary"
      density="compact"
      hide-details="auto"
    >
      <template #label>
        <span>
          {{ t(`agreements.${agreement.name}.label`) }}
          <!-- the link opens the document (and does not check the box) -->
          <a href="#" class="agreement-link" @click.stop.prevent="openedName = agreement.name">{{ agreement.title }}</a>
          <span class="text-caption ms-1">({{ t('agreements.version', agreement) }})</span>
        </span>
      </template>
    </v-checkbox>

    <AgreementDocument :agreement="opened" @close="openedName = null" />
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import ComponentsUtils from './components.utils.js';
import AgreementDocument from './base.agreements.document.vue';
const { t } = useI18n();

/**
 * v-model: the versions of the agreements when all are checked, null otherwise
 */
defineProps({
  modelValue: { type: Object, default: null },
});
const emit = defineEmits(['update:modelValue']);

const { agreements, error, load } = ComponentsUtils.useAgreements();
const checked = reactive({});

// the document that is open (by its name: it is shown in the language of the UI, also after a change of language)
const openedName = ref(null);
const opened = computed(() => agreements.value.find((agreement) => agreement.name === openedName.value) || null);

const requiredRule = (v) => !!v || t('agreements.required');

// an agreement with a new version (its document changed) is not checked anymore: it must be read again
const versionsRead = {};
watch(agreements, (list) => {
  for (const agreement of list) {
    if (versionsRead[agreement.name] !== agreement.version) {
      checked[agreement.name] = false;
      versionsRead[agreement.name] = agreement.version;
    }
  }
});

// the value: the versions, only when every agreement is checked
const versions = computed(() => {
  const list = agreements.value;
  if (!list.length || !list.every((agreement) => checked[agreement.name])) {
    return null;
  }

  const entries = list.map((agreement) => [agreement.name, agreement.version]);
  return Object.fromEntries(entries);
});
watch(versions, (value) => emit('update:modelValue', value), { immediate: true });

/**
 * read the agreements again (the server refused the versions): true when a document changed since it was read
 */
async function refresh() {
  const before = { ...versionsRead };
  await load();

  return agreements.value.some((agreement) => before[agreement.name] !== agreement.version);
}

/**
 * expose
 */
defineExpose({ refresh });
</script>

<style scoped>
.agreement-link {
  color: rgb(var(--v-theme-primary));
}
</style>
