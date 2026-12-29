<template>
  <!--
        a confirmation that asks for the current password (an action on the own account that can not be undone, like
        its delete): confirm emits the password, the dialog closes and forgets it
  -->
  <v-dialog v-model="visible" max-width="500px">
    <v-card>
      <v-card-title>{{ t(titleKey) }}</v-card-title>
      <v-card-text>
        <div class="mb-4">{{ t(messageKey) }}</div>
        <v-form ref="formRef" v-model="formValid" @submit.prevent="onConfirm">
          <v-text-field
            v-model="password"
            :label="t('password.current')"
            type="password"
            autocomplete="current-password"
            :rules="[passwordReqRule]"
            required
          />
        </v-form>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn text @click="onCancel">{{ t(cancelKey) }}</v-btn>
        <v-btn :color="okColor" :disabled="!formValid" @click="onConfirm">{{ t(okKey) }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import ComponentsUtils from './components.utils.js';
import { useI18n } from 'vue-i18n';
const { t } = useI18n();

/**
 * props
 */
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  titleKey: { type: String, default: 'delete' },
  messageKey: { type: String, default: 'delete_confirm' },
  okKey: { type: String, default: 'delete' },
  cancelKey: { type: String, default: 'cancel' },
  okColor: { type: String, default: 'error' },
});

/**
 * emit: confirm with the password
 */
const emit = defineEmits(['update:modelValue', 'confirm', 'cancel']);

const formRef = ref(null);
const formValid = ref(false);
const password = ref('');
const passwordReqRule = (v) => ComponentsUtils.Edit.Rules.passwordReq(v, t);

/**
 * visible
 */
const visible = computed({
  get: () => !!props.modelValue,
  set: (v) => emit('update:modelValue', v),
});

// the password is empty each time the dialog opens or closes (it is not kept)
watch(visible, () => {
  password.value = '';
});

/**
 * on cancel
 */
function onCancel() {
  emit('cancel');
  emit('update:modelValue', false);
}

/**
 * on confirm: a password is required (the rule of the field), then the dialog closes
 */
async function onConfirm() {
  const result = await formRef.value?.validate();
  if (!result?.valid) {
    return;
  }

  emit('confirm', password.value);
  emit('update:modelValue', false);
}
</script>

<style scoped></style>
