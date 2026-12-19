<template>
  <!--
        the agreements to accept before using the account (an account created before them, or a changed document): the
        layout shows this page instead of the page that was opened, until they are accepted; a user that does not accept
        them can log out, or delete its account (shown on demand and confirmed with its current password, like in the
        profile)
  -->
  <v-row justify="center">
    <v-col cols="12" md="10" lg="8" xl="6">
      <v-card>
        <v-card-title class="text-wrap">{{ t('agreements.title') }}</v-card-title>
        <v-card-text>
          <div class="mb-4 text-medium-emphasis">{{ t('agreements.intro') }}</div>
          <AgreementsChecks ref="checksRef" v-model="versions" />
          <v-alert v-if="error" type="error" density="compact" class="mt-2">{{ error }}</v-alert>
        </v-card-text>
        <v-card-actions>
          <v-btn variant="text" @click="emit('logout')">{{ t('logout') }}</v-btn>
          <ShowDelete v-model="showDelete" />
          <v-btn
            v-if="showDelete"
            color="error"
            variant="text"
            :disabled="deleteCall.inProgress"
            :loading="deleteCall.loading"
            @click="confirmDelete = true"
          >
            {{ t('account.delete') }}
          </v-btn>
          <v-spacer />
          <v-btn
            color="primary"
            :disabled="!versions || acceptCall.inProgress"
            :loading="acceptCall.loading"
            @click="handleAccept"
          >
            {{ t('agreements.accept') }}
          </v-btn>
        </v-card-actions>
      </v-card>

      <ConfirmPasswordDialog
        v-model="confirmDelete"
        titleKey="account.delete"
        messageKey="account.delete.confirm"
        okKey="account.delete"
        @confirm="handleDelete"
      />
    </v-col>
  </v-row>
</template>

<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import Api from '../api/api.js';
import ComponentsUtils from './components.utils.js';
import AgreementsChecks from './base.agreements.checks.vue';
import ConfirmPasswordDialog from './base.confirm.password.dialog.vue';
import ShowDelete from './base.show.delete.vue';
import { useAppStore, useAuthStore } from '../stores/stores.js';
import { useI18n } from 'vue-i18n';
const { t } = useI18n();

const emit = defineEmits(['logout']);

const router = useRouter();
const authStore = useAuthStore();
const checksRef = ref(null);
const versions = ref(null); // the versions of the agreements, when all are checked
const error = ref('');
const acceptCall = ComponentsUtils.useSingleCall(); // one call at a time

const showDelete = ref(false);
const confirmDelete = ref(false);
const deleteCall = ComponentsUtils.useSingleCall(); // one call at a time

async function handleAccept() {
  await acceptCall.run(accept);
}

/**
 * accept the versions that were read: nothing is left to accept, the layout shows the page that was opened
 */
async function accept() {
  error.value = '';
  try {
    await Api.acceptAgreements(authStore.raw?.userID, versions.value);
    authStore.save({ raw: { ...authStore.raw, agreementsPending: [] } });
  } catch (e) {
    console.error('Error accepting the agreements', e);

    // a document changed after it was read: it is read again (its box is not checked anymore)
    const changed = await checksRef.value?.refresh();
    error.value = changed ? t('agreements.changed') : ComponentsUtils.getErrorText(e, t);
  }
}

/**
 * delete the account with the current password (of the confirmation): then the session is gone, so the local data is
 * cleared and the login is shown
 */
async function handleDelete(password) {
  await deleteCall.run(() => deleteAccount(password));
}

async function deleteAccount(password) {
  error.value = '';
  try {
    await Api.deleteAccount({ password });

    authStore.clear();
    useAppStore().clear();
    router.push('/login');
  } catch (e) {
    console.error('Error deleting the account', e);
    const errText = ComponentsUtils.getErrorText(e, t);
    error.value = `${t('account.delete.error')} - ${errText}`;
  }
}
</script>
