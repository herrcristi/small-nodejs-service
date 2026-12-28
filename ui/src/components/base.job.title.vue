<template>
  <div class="job-title">
    <div>{{ title }}</div>
    <div v-if="message" class="text-caption text-medium-emphasis">{{ message }}</div>
  </div>
</template>

<script setup>
/**
 * the title of a job or of an inner job (what it is), with its message under it (what it does now, it may be long)
 */
import { computed } from 'vue';
import ComponentsUtils from './components.utils.js';
import { useI18n } from 'vue-i18n';
const { locale } = useI18n();

/**
 * props
 */
const props = defineProps({
  item: { type: Object, required: true },
});

const title = computed(() => ComponentsUtils.getServerText(props.item, 'title', locale.value));
const message = computed(() => ComponentsUtils.getServerText(props.item, 'message', locale.value));
</script>

<style scoped>
/* a long word (a link, an id) does not make the column wider */
.job-title {
  overflow-wrap: anywhere;
}
</style>
