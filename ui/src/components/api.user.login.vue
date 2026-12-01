<template>
  <v-container class="fill-height" fluid>
    <v-row align="center" justify="center">
      <v-col cols="12" sm="8" md="4">
        <v-card>
          <v-card-title class="d-flex align-center">
            {{ t('login') || 'Login' }}
            <v-spacer />
            <!-- the language of the page (the language of the user is applied by the login) -->
            <LanguageMenu />
          </v-card-title>
          <v-card-text>
            <v-form ref="form" v-model="valid">
              <v-text-field
                v-model="username"
                :label="t('login.username') || 'Username'"
                :rules="[(v) => !!v || t('login.username.required') || 'Username is required']"
                outlined
                dense
              />
              <v-text-field
                v-model="password"
                :label="t('login.password') || 'Password'"
                type="password"
                :rules="[(v) => !!v || t('login.password.required') || 'Password is required']"
                outlined
                dense
              />
              <!-- cookie-based auth is used by default; no client-side "remember me" persistence -->
            </v-form>
            <v-alert type="error" v-if="error" dense text>
              {{ error }}
            </v-alert>
          </v-card-text>
          <v-card-actions>
            <v-btn variant="text" size="small" @click="openForgot">{{ t('password.forgot') }}</v-btn>
            <v-spacer />
            <v-btn color="primary" :disabled="loginCall.inProgress" :loading="loginCall.loading" @click="handleSubmit">
              {{ t('login.submit') || 'Login' }}
            </v-btn>
          </v-card-actions>
        </v-card>

        <!-- the legal documents: they can be read before the login -->
        <div class="text-center text-caption mt-3">
          <AgreementsLinks />
        </div>
      </v-col>
    </v-row>

    <!-- 
          forgot password: an email with a link to set a new password is sent (the answer is the same for an address
          without an account, so it does not tell if an account exists)
    -->
    <v-dialog v-model="forgotDialog" max-width="500px">
      <v-card>
        <v-card-title>{{ t('password.forgot.title') }}</v-card-title>
        <v-card-text>
          <div class="mb-4">{{ forgotSent ? t('password.forgot.sent') : t('password.forgot.info') }}</div>
          <v-form v-if="!forgotSent" ref="forgotFormRef" v-model="forgotFormValid">
            <v-text-field v-model="forgotEmail" :label="t('email')" :rules="[emailReqRule, emailValidRule]" required />
          </v-form>
          <v-alert v-if="forgotError" type="error" density="compact">{{ forgotError }}</v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn text @click="forgotDialog = false">{{ forgotSent ? t('close') : t('cancel') }}</v-btn>
          <v-btn
            v-if="!forgotSent"
            color="primary"
            :disabled="!forgotFormValid || forgotCall.inProgress"
            :loading="forgotCall.loading"
            @click="handleForgot"
          >
            {{ t('password.forgot.send') }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<script setup>
import { ref } from 'vue';
import Api from '../api/api.js';
import { processLoginResponse } from '../auth.js';
import ComponentsUtils from './components.utils.js';
import LanguageMenu from './base.language.menu.vue';
import AgreementsLinks from './base.agreements.links.vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
const { t } = useI18n();

/*
 * props
 */
const props = defineProps({
  tenantID: { type: String, default: null },
  next: { type: String, default: '/' },
});

const username = ref('');
const password = ref('');
// Always use cookies for authentication (HttpOnly) by default
const withCreds = ref(true);
const loginCall = ComponentsUtils.useSingleCall(); // one login at a time (handleSubmit)
const error = ref(null);
const valid = ref(true);
const router = useRouter();

/**
 * only allow relative URLs starting with /
 */
function isValidRedirectUrl(url) {
  try {
    const decoded = decodeURIComponent(url);
    return decoded.startsWith('/') && !decoded.includes('://');
  } catch {
    return false;
  }
}

/**
 * handle submit: one login at a time (a page: its button is disabled until the answer, with a spinner when it takes
 * long), so a second click (or Enter) does not start a second session
 */
async function handleSubmit() {
  await loginCall.run(submit);
}

/**
 * submit login form
 */
async function submit() {
  error.value = null;
  if (!username.value || !password.value) {
    error.value = 'Please enter username and password';
    return;
  }

  try {
    // call the backend login
    const resp = await Api.login({ username: username.value, password: password.value }, withCreds.value);

    // process the response; if user asked to send cookies, treat auth as cookie-based
    const r = await processLoginResponse(resp, { useCookies: withCreds.value });
    if (r.error) {
      throw r.error.error;
    }
    if (r.status !== 200) {
      throw new Error('Authentication failed');
    }

    // only allow relative URLs starting with /
    const nextUrl = isValidRedirectUrl(props.next) ? props.next : '/';

    // if tenant already selected, redirect to next
    if (r.tenantID) {
      // if tenant changed, reset next to /
      let target = nextUrl;
      if (props.tenantID && props.tenantID !== r.tenantID) {
        target = '/';
      }
      // redirect to next
      const nextPath = decodeURIComponent(target);
      router.push(nextPath);
    } else {
      // redirect to tenant selection page and pass next
      const tenantIDParam = props.tenantID ? encodeURIComponent(props.tenantID) : '';
      const nextParam = encodeURIComponent(nextUrl);
      router.push(`/tenants?tenantID=${tenantIDParam}&next=${nextParam}`);
    }
  } catch (e) {
    // a refused login (401): the same text for every reason (the server does not tell the reason either)
    if (e?.response?.status === 401) {
      error.value = t('login.failed');
    } else {
      error.value = ComponentsUtils.getErrorText(e, t);
    }
  }
}

/**
 * forgot password
 */
const forgotDialog = ref(false);
const forgotEmail = ref('');
const forgotFormRef = ref(null);
const forgotFormValid = ref(false);
const forgotCall = ComponentsUtils.useSingleCall(); // one email at a time (handleForgot)
const forgotSent = ref(false);
const forgotError = ref('');

const emailReqRule = (v) => ComponentsUtils.Edit.Rules.emailReq(v, t);
const emailValidRule = (v) => ComponentsUtils.Edit.Rules.emailValid(v, t);

function openForgot() {
  forgotEmail.value = username.value || '';
  forgotSent.value = false;
  forgotError.value = '';
  forgotDialog.value = true;
}

/**
 * send: one call at a time, so a second click sends no second email; the dialog shows the answer, so it stays open and
 * its button is disabled until the answer, with a spinner when it takes long
 */
async function handleForgot() {
  await forgotCall.run(sendForgot);
}

async function sendForgot() {
  if (forgotFormRef.value && typeof forgotFormRef.value.validate === 'function') {
    const ok = await forgotFormRef.value.validate();
    if (!ok) {
      return;
    }
  }

  forgotError.value = '';
  try {
    const email = forgotEmail.value.trim();
    await Api.resetUserPassword({ username: email });
    forgotSent.value = true;
  } catch (e) {
    console.error('Error asking for a password reset', e);
    forgotError.value = ComponentsUtils.getErrorText(e, t);
  }
}
</script>

<style scoped>
.v-card {
  max-width: 800px;
}
</style>
