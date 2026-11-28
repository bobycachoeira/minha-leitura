<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { inviteStatus } from '../../api/space-api.js'
import { ApiRequestError } from '../../api/client.js'
import { clearPendingInvite, setPendingInvite } from '../../lib/pending-invite.js'
import { useSessionStore } from '../../stores/session.js'
import AppIcon from '../../components/AppIcon.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const status = ref<'working' | 'error'>('working')
const message = ref('Validando seu convite…')

function token(): string {
  const query = route.query
  if (typeof query.token === 'string') return query.token
  if (typeof query.invite === 'string') return query.invite
  return ''
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message
  return 'Não foi possível validar o convite. Peça um novo ao titular.'
}

async function run(): Promise<void> {
  const value = token()
  if (!value) {
    status.value = 'error'
    message.value = 'Convite inválido: link sem código.'
    return
  }
  try {
    await inviteStatus(value)
  } catch (error) {
    clearPendingInvite()
    status.value = 'error'
    message.value = errorMessage(error)
    return
  }
  // Persiste o convite: o login pode ser reaberto em outra aba/sem o redirect.
  setPendingInvite(value)
  const target = { path: '/space', query: { invite: value } }
  if (session.isAuthenticated) {
    await router.replace(target)
    return
  }
  await router.replace({ name: 'login', query: { redirect: `/space?invite=${value}` } })
}

onMounted(run)
</script>

<template>
  <div class="app-shell paper-grain grid min-h-full place-items-center px-4 py-10">
    <div class="relative z-10 w-full max-w-sm">
      <div class="card space-y-4 p-6 text-center">
        <span class="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-oxblood text-white shadow-book">
          <AppIcon name="space" :size="26" />
        </span>
        <h1 class="display-hero text-2xl">Convite do espaço</h1>
        <p class="text-sm text-ink-soft">{{ message }}</p>
        <button
          v-if="status === 'error'"
          type="button"
          class="btn btn-secondary w-full"
          @click="router.push({ name: 'login' })"
        >
          Ir para o login
        </button>
      </div>
    </div>
  </div>
</template>
