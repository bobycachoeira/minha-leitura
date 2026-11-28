<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import type { ReadStatus } from '@ml/shared'
import type { LocalBook, LocalUserBook } from '../../db/schema.js'
import { useLibraryStore } from '../../stores/library.js'
import { useMembersStore } from '../../stores/members.js'
import { useSessionStore } from '../../stores/session.js'
import { useSyncStore } from '../../stores/sync.js'
import BookCover from './BookCover.vue'
import BookForm from './BookForm.vue'
import AppIcon from '../../components/AppIcon.vue'
import Avatar from '../../components/Avatar.vue'
import FormatPrompt from '../../components/FormatPrompt.vue'
import SkeletonBlock from '../../components/SkeletonBlock.vue'

type View = 'estante' | 'desejos' | 'catalogo'

const library = useLibraryStore()
const members = useMembersStore()
const session = useSessionStore()
const sync = useSyncStore()
const showForm = ref(false)
const view = ref<View>('estante')
const statusFilter = ref<ReadStatus | 'todos'>('todos')
const search = ref('')
const viewer = ref<string>('me')
const viewerPinned = ref(false)
const VIEWER_KEY_PREFIX = 'ml.library.viewer'

const shelfStatuses: ReadStatus[] = ['a_ler', 'lendo', 'lido', 'abandonado']

const myId = computed(() => session.user?.id ?? '')
const selectedOwner = computed(() => (viewer.value === 'me' ? myId.value : viewer.value))
const shelf = computed(() => library.shelfFor(selectedOwner.value))
const catalogShelf = computed(() => library.shelfFor(myId.value))
const others = computed(() => members.members.filter((m) => !m.isSelf))
const queue = computed(() => (viewer.value === 'me' ? library.myQueue() : []))
const viewerName = computed(() =>
  viewer.value === 'me' ? 'você' : members.nameOf(viewer.value),
)

function viewerStorageKey(): string | null {
  return session.spaceId ? `${VIEWER_KEY_PREFIX}.${session.spaceId}` : null
}

function saveViewer(value: string): void {
  const key = viewerStorageKey()
  if (key) localStorage.setItem(key, value)
}

function chooseViewer(value: string): void {
  viewer.value = value
  viewerPinned.value = true
  saveViewer(value)
}

/** Restaura a estante que a pessoa estava vendo neste espaço. */
function initViewer(): void {
  const key = viewerStorageKey()
  const stored = key ? localStorage.getItem(key) : null
  if (stored === 'me' || (stored && members.members.some((member) => member.user === stored))) {
    viewer.value = stored
    viewerPinned.value = true
    return
  }
  viewer.value = 'me'
  viewerPinned.value = false
}

/**
 * Quem acabou de entrar no espaço ainda não tem estante própria. Nesse caso,
 * mostra a estante de quem já cadastrou livros e lembra a escolha.
 */
function maybeShowPartnerShelf(): void {
  if (viewerPinned.value || viewer.value !== 'me') return
  if (library.shelfFor(myId.value).some((entry) => entry.userBook)) return
  const other = others.value.find((member) =>
    library.shelfFor(member.user).some((entry) => entry.userBook),
  )
  if (!other) return
  viewer.value = other.user
  viewerPinned.value = true
  saveViewer(other.user)
}

function queueIndex(bookId: string): number {
  return queue.value.findIndex((b) => b.book === bookId)
}

const shelfCount = computed(() => shelf.value.filter((e) => isOwned(e.userBook)).length)
const wishCount = computed(() => shelf.value.filter((e) => isWish(e.userBook)).length)
const catalogCount = computed(() => library.books.length)

type ShelfEntry = { book: LocalBook; userBook: LocalUserBook | null }

function isOwned(ub: ShelfEntry['userBook']): boolean {
  return !!ub && ub.owned
}
function isWish(ub: ShelfEntry['userBook']): boolean {
  return !!ub && !ub.owned
}
/** Owned books not started yet (queue for the next reading). */
function inQueue(ub: ShelfEntry['userBook']): boolean {
  return !!ub && ub.owned && (ub.status === 'a_ler' || ub.status === 'quero_ler')
}

const filtered = computed(() => {
  const term = search.value.trim().toLowerCase()
  const base = view.value === 'catalogo' ? catalogShelf.value : shelf.value
  let pool = base
  if (view.value === 'estante') pool = base.filter((e) => isOwned(e.userBook))
  else if (view.value === 'desejos') pool = base.filter((e) => isWish(e.userBook))
  return pool.filter(({ book, userBook }) => {
    const matchesStatus =
      view.value !== 'estante' || statusFilter.value === 'todos' || userBook?.status === statusFilter.value
    const matchesTerm =
      term.length === 0 ||
      book.title.toLowerCase().includes(term) ||
      book.authors.some((author) => author.toLowerCase().includes(term))
    return matchesStatus && matchesTerm
  })
})

const statusLabels: Record<ReadStatus | 'todos', string> = {
  todos: 'Todos',
  quero_ler: 'Desejo',
  a_ler: 'Ainda vou ler',
  lendo: 'Lendo',
  lido: 'Li',
  abandonado: 'Deixei',
}

async function moveToShelf(bookId: string): Promise<void> {
  await library.updateUserBook(bookId, { status: 'lendo' })
}

/** Marks a wishlist book as owned (moves it to the shelf) after choosing the format. */
const formatOpen = ref(false)
const pendingOwn = ref<{ id: string; title: string } | null>(null)

function askOwned(bookId: string, title: string): void {
  pendingOwn.value = { id: bookId, title }
  formatOpen.value = true
}

async function confirmFormat(format: 'fisico' | 'ereader'): Promise<void> {
  const target = pendingOwn.value
  formatOpen.value = false
  if (!target) return
  await library.updateUserBook(target.id, { owned: true, format, status: 'a_ler' })
  pendingOwn.value = null
}

async function addToCatalog(bookId: string): Promise<void> {
  await library.updateUserBook(bookId, { status: 'quero_ler' })
}

async function loadShelfView(): Promise<void> {
  await Promise.all([library.load(), members.load()])
  initViewer()
  maybeShowPartnerShelf()
}

onMounted(() => void loadShelfView())

// Troca de espaço: restaura a estante vista naquele espaço.
watch(() => session.spaceId, () => void loadShelfView())

// Refresh the shelf when a background sync brings new data.
watch(
  () => sync.lastSyncedAt,
  async () => {
    await library.load()
    maybeShowPartnerShelf()
  },
)
</script>

<template>
  <section class="space-y-5">
    <header class="flex items-end justify-between gap-3">
      <div>
        <p class="eyebrow">Sua coleção</p>
        <h1 class="display-hero mt-1 text-3xl">Estante &amp; Desejos</h1>
      </div>
      <button class="btn btn-primary btn-sm" @click="showForm = !showForm">
        <AppIcon :name="showForm ? 'close' : 'plus'" :size="16" />
        {{ showForm ? 'Fechar' : 'Livro' }}
      </button>
    </header>

    <Transition name="page">
      <BookForm v-if="showForm" />
    </Transition>

    <div v-if="members.hasPartner && view !== 'catalogo'" class="flex flex-wrap items-center gap-2">
      <button class="chip" :class="{ 'chip-active': viewer === 'me' }" @click="chooseViewer('me')">
        <Avatar :name="members.me?.name ?? session.user?.name ?? 'Eu'" :size="18" /> Eu
      </button>
      <button
        v-for="member in others"
        :key="member.id"
        class="chip"
        :class="{ 'chip-active': viewer === member.user }"
        @click="chooseViewer(member.user)"
      >
        <Avatar :name="member.name" :size="18" /> {{ member.name }}
      </button>
      <p v-if="viewer !== 'me'" class="w-full text-xs text-ink-mute">
        Mostrando a estante de {{ viewerName }}.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <button class="chip" :class="{ 'chip-active': view === 'estante' }" @click="view = 'estante'">
        <AppIcon name="books" :size="15" /> Estante ·
        <SkeletonBlock v-if="library.loading" class="inline-block h-3 w-5 align-middle" />
        <template v-else>{{ shelfCount }}</template>
      </button>
      <button class="chip" :class="{ 'chip-active': view === 'desejos' }" @click="view = 'desejos'">
        <AppIcon name="bookmark" :size="15" /> Desejos ·
        <SkeletonBlock v-if="library.loading" class="inline-block h-3 w-5 align-middle" />
        <template v-else>{{ wishCount }}</template>
      </button>
      <button class="chip" :class="{ 'chip-active': view === 'catalogo' }" @click="view = 'catalogo'">
        <AppIcon name="search" :size="15" /> Catálogo ·
        <SkeletonBlock v-if="library.loading" class="inline-block h-3 w-5 align-middle" />
        <template v-else>{{ catalogCount }}</template>
      </button>
    </div>

    <div class="flex flex-col gap-2.5 sm:flex-row sm:items-center">
      <div class="relative flex-1">
        <AppIcon name="search" :size="18" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-mute" />
        <input v-model="search" type="search" placeholder="Buscar por título ou autor" class="input pl-10" />
      </div>
      <select v-if="view === 'estante'" v-model="statusFilter" class="select sm:w-40">
        <option v-for="status in ['todos', ...shelfStatuses]" :key="status" :value="status">
          {{ statusLabels[status as ReadStatus | 'todos'] }}
        </option>
      </select>
    </div>

    <div v-if="library.loading && filtered.length === 0" class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3">
      <div v-for="n in 6" :key="`skeleton-${n}`" class="flex flex-col gap-2">
        <SkeletonBlock class="aspect-[2/3] w-full rounded-xl" />
        <SkeletonBlock class="h-4 w-3/4" />
        <SkeletonBlock class="h-3 w-1/2" />
      </div>
    </div>

    <div v-else-if="filtered.length === 0" class="card grid place-items-center gap-2 p-10 text-center">
      <AppIcon :name="view === 'desejos' ? 'bookmark' : view === 'catalogo' ? 'search' : 'books'" :size="26" class="text-ink-mute" />
      <p class="text-sm text-ink-soft">
        {{
          view === 'desejos'
            ? 'Nenhum desejo de leitura ainda.'
            : view === 'catalogo'
              ? 'O catálogo do espaço está vazio.'
              : 'A estante está vazia.'
        }}
      </p>
      <button v-if="!showForm" class="btn btn-secondary btn-sm" @click="showForm = true">Adicionar um livro</button>
    </div>

    <ul v-else class="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3">
      <li v-for="entry in filtered" :key="entry.book.id" class="book-tile flex flex-col gap-2">
        <RouterLink :to="`/library/${entry.book.id}`">
          <BookCover
            :book-id="entry.book.id"
            :title="entry.book.title"
            :author="entry.book.authors[0]"
            :cover-url="entry.book.coverUrl"
            :ribbon="entry.userBook?.status === 'lendo'"
          />
        </RouterLink>
        <div class="min-h-[2.6rem]">
          <p class="line-clamp-2-safe text-sm font-medium leading-snug text-ink">{{ entry.book.title }}</p>
          <p class="truncate text-xs text-ink-mute">{{ entry.book.authors.join(', ') || '—' }}</p>
          <span
            v-if="entry.userBook?.format"
            class="chip !py-0 text-[0.58rem]"
            :class="
              entry.userBook.format === 'ereader'
                ? '!text-sky-600 !border-sky/40'
                : '!text-saffron-600 !border-saffron/40'
            "
          >
            {{ entry.userBook.format === 'fisico' ? 'Físico' : 'E-reader' }}
          </span>
          <p
            v-if="view === 'estante' && viewer === 'me' && inQueue(entry.userBook) && queueIndex(entry.book.id) === 0"
            class="text-[0.62rem] font-semibold text-sage"
          >
            Próximo da fila
          </p>
        </div>
        <template v-if="view === 'catalogo'">
          <button
            v-if="!entry.userBook"
            class="btn btn-secondary btn-sm mt-auto w-full"
            @click="addToCatalog(entry.book.id)"
          >
            <AppIcon name="plus" :size="15" /> Adicionar
          </button>
          <span v-else class="mt-auto text-center text-xs text-ink-mute">
            {{ statusLabels[entry.userBook.status] }}
          </span>
        </template>
        <template v-else-if="view === 'estante' && viewer === 'me' && inQueue(entry.userBook)">
          <div class="mt-auto flex items-center gap-1">
            <button
              class="btn btn-ghost btn-sm !px-2"
              aria-label="Subir na fila"
              :disabled="queueIndex(entry.book.id) <= 0"
              @click="library.moveInQueue(entry.book.id, 'up')"
            >
              <AppIcon name="back" :size="14" class="rotate-90" />
            </button>
            <button
              class="btn btn-ghost btn-sm !px-2"
              aria-label="Descer na fila"
              :disabled="queueIndex(entry.book.id) >= queue.length - 1"
              @click="library.moveInQueue(entry.book.id, 'down')"
            >
              <AppIcon name="back" :size="14" class="-rotate-90" />
            </button>
            <button class="btn btn-primary btn-sm ml-auto" @click="moveToShelf(entry.book.id)">
              <AppIcon name="books" :size="15" /> Ler
            </button>
          </div>
        </template>
        <template v-else-if="view === 'desejos' && viewer === 'me'">
          <button class="btn btn-secondary btn-sm mt-auto w-full" @click="askOwned(entry.book.id, entry.book.title)">
            <AppIcon name="check" :size="15" /> Adquiri
          </button>
        </template>
      </li>
    </ul>

    <FormatPrompt :open="formatOpen" :title="pendingOwn?.title" @choose="confirmFormat" @close="formatOpen = false" />
  </section>
</template>
