<template>
  <v-progress-linear
    class="job-progress"
    :model-value="props.percentage"
    :color="ComponentsUtils.getJobStateColor(props.state)"
    height="18"
    rounded
  >
    <span class="text-caption">{{ shownPercentage }}%</span>
  </v-progress-linear>
</template>

<script setup>
/**
 * the progress of a job or of an inner job: a bar in the color of its state, with its percentage
 */
import { computed } from 'vue';
import ComponentsUtils from './components.utils.js';

/**
 * props
 */
const props = defineProps({
  percentage: { type: Number, default: 0 },
  state: { type: String, default: null },
});

/**
 * a whole number, rounded down: 100 only when it is done (99.96 -> 99)
 */
const shownPercentage = computed(() => Math.floor(props.percentage));
</script>

<style scoped>
.job-progress {
  min-width: 120px;
}
</style>
