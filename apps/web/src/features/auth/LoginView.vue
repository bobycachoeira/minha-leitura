<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { requestMagicLink, verifyMagicLink } from '../../api/auth-api.js'
import { resolvePostLoginPath } from '../../lib/post-login.js'
import { useSessionStore } from '../../stores/session.js'
import AppIcon from '../../components/AppIcon.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const email = ref('')
const status = ref<string | null>(null)
const busy = ref(false)
const sent = ref(false)
const code = ref('')

function extractToken(value: string): string {
  const raw = value.trim()
  if (!raw) return ''
  try {
    return new URL(raw).searchParams.get('token')?.trim() || raw
  } catch {
    return raw
  }
}

function verifyCode(): void {
  const token = extractToken(code.value)
  if (token) void consumeToken(token)
}

async function sendLink(): Promise<void> {
  if (!email.value.trim()) return
  busy.value = true
  status.value = null
  try {
    await requestMagicLink(email.value.trim())
    sent.value = true
    status.value = 'Se o e-mail existir, enviamos um código de acesso.'
  } catch {
    status.value = 'Não foi possível enviar o código agora.'
  } finally {
    busy.value = false
  }
}

async function consumeToken(token: string): Promise<void> {
  busy.value = true
  status.value = null
  try {
    const result = await verifyMagicLink(token, email.value.trim())
    if (result.stepUpRequired && result.userId) {
      session.setUser({ id: result.userId })
      await router.push({ name: 'two-factor', query: { userId: result.userId } })
      return
    }
    if (result.token && result.record) {
      session.setToken(result.token)
      session.setUser({ id: result.record.id, email: result.record.email, name: result.record.name })
      const redirect = await resolvePostLoginPath(
        typeof route.query.redirect === 'string' ? route.query.redirect : undefined,
      )
      await router.push(redirect)
    }
  } catch {
    status.value = 'Código inválido ou expirado.'
  } finally {
    busy.value = false
  }
}

watch(sent, async (value) => {
  if (!value) return
  await nextTick()
  document.getElementById('access-code')?.focus()
})

onMounted(() => {
  const token = route.query.token
  if (typeof token === 'string') void consumeToken(token)
})
</script>

<template>
  <div class="app-shell paper-grain grid min-h-full place-items-center px-4 py-10">
    <div class="relative z-10 w-full max-w-sm">
      <div class="mb-6 text-center">
        <span class="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-oxblood text-white shadow-book">
          <AppIcon name="books" :size="28" />
        </span>
        <h1 class="brand-mark mt-4 text-2xl text-ink">Minha Leitura</h1>
        <p class="eyebrow mt-1">minha estante de leitura</p>
      </div>

      <div class="card space-y-4 p-6">
        <div>
          <h2 class="display-hero text-2xl">Entrar</h2>
          <p class="mt-1 text-sm text-ink-soft">Sem senha. Enviamos um código de acesso para o seu e-mail.</p>
        </div>

        <form v-if="!sent" class="space-y-3" @submit.prevent="sendLink">
          <label class="block">
            <span class="label">E-mail</span>
            <input v-model="email" type="email" required autocomplete="email" class="input mt-1.5" placeholder="voce@exemplo.com" />
          </label>
          <button v-busy="busy" type="submit" class="btn btn-primary w-full" :disabled="busy">
            {{ busy ? 'Enviando…' : 'Enviar código de acesso' }}
          </button>
        </form>

        <div v-else class="space-y-3">
          <p class="text-sm text-ink-soft">
            Enviamos um código para <strong>{{ email }}</strong>. Ele expira em 15 minutos.
          </p>
          <div class="flex gap-2">
            <button class="btn btn-secondary flex-1" :disabled="busy" @click="sendLink">
              Reenviar
            </button>
            <button class="btn btn-ghost flex-1" @click="sent = false">Trocar e-mail</button>
          </div>

          <form class="space-y-2 border-t border-line pt-4" @submit.prevent="verifyCode">
            <label class="block">
              <span class="label">Código de acesso</span>
              <input
                id="access-code"
                v-model="code"
                class="input mt-1.5 text-center text-lg tracking-[0.4em]"
                inputmode="numeric"
                autocomplete="one-time-code"
                maxlength="6"
                placeholder="000000"
              />
            </label>
            <button type="submit" class="btn btn-primary w-full" :disabled="busy || !code.trim()">
              {{ busy ? 'Entrando…' : 'Entrar com o código' }}
            </button>
          </form>
        </div>

        <p v-if="status" class="text-sm text-ink-soft" role="status">{{ status }}</p>
      </div>
      <p class="mt-6 text-center text-xs text-ink-mute">Sua estante de leitura — com espaço para compartilhar.</p>
    </div>
  </div>
</template>
