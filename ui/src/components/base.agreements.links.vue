<template>
  <!--
        the links to the documents of the agreements (the end user license agreement, the terms and conditions, the
        privacy policy), each opens in a dialog; they can be read at any time, also before the login
  -->
  <span>
    <template v-for="(agreement, i) in agreements" :key="agreement.name">
      <span v-if="i > 0" class="mx-2">·</span>
      <a href="#" class="agreement-link" @click.prevent="openedName = agreement.name">{{ agreement.title }}</a>
    </template>
    <AgreementDocument :agreement="opened" @close="openedName = null" />
  </span>
</template>

<script setup>
import { ref, computed } from 'vue';
import ComponentsUtils from './components.utils.js';
import AgreementDocument from './base.agreements.document.vue';

const { agreements } = ComponentsUtils.useAgreements();

// the document that is open (by its name: it is shown in the language of the UI, also after a change of language)
const openedName = ref(null);
const opened = computed(() => agreements.value.find((agreement) => agreement.name === openedName.value) || null);
</script>

<style scoped>
.agreement-link {
  color: inherit;
  text-decoration: underline;
}
</style>
