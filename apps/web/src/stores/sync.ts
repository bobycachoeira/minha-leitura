import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import type { Table } from 'dexie'
import { apiFetch } from '../api/client.js'
import { db } from '../db/schema.js'
import type { OutboxItem } from '../db/schema.js'
import { listOutbox, settleOutbox, failOutbox } from '../db/repositories.js'
import { useErrorsStore } from './errors.js'
import { useSessionStore } from './session.js'
import type { PushResponse, PullResponse, PullChange } from '@ml/shared'

const CURSOR_KEY = 'ml.cursor'

/** Cursor por espaço: entrar em um espaço novo precisa baixar o histórico dele. */
function cursorKeyFor(spaceId: string | null): string | null {
  return spaceId ? `${CURSOR_KEY}.${spaceId}` : null
}

type ServerRecord = Record<string, unknown>

function toLocalBook(record: ServerRecord) {
  return {
    id: String(record.id),
    space: String(record.space),
    syncId: String(record.sync_id),
    title: String(record.title ?? ''),
    authors: (record.authors as string[]) ?? [],
    isbn: (record.isbn as string) || null,
    coverUrl: (record.cover_url as string) || null,
    totalPages: (record.total_pages as number) ?? null,
    genres: (record.genres as string[]) ?? [],
    source: (record.source as 'manual') ?? 'manual',
    externalId: (record.external_id as string) || null,
    deletedAt: (record.deleted_at as string) ?? null,
    updated: (record.updated as string) ?? undefined,
    _dirty: false,
  }
}

function toLocalUserBook(record: ServerRecord) {
  return {
    id: String(record.id),
    space: String(record.space),
    syncId: String(record.sync_id),
    owner: String(record.owner),
    book: String(record.book),
    status: (record.status as 'quero_ler') ?? 'quero_ler',
    currentPage: (record.current_page as number) ?? 0,
    rating: (record.rating as number) ?? null,
    notes: (record.notes as string) ?? null,
    review: (record.review as string) ?? null,
    reviewPublic: Boolean(record.review_public),
    queueOrder: (record.queue_order as number) ?? null,
    owned: Boolean(record.owned),
    format: (record.format as 'fisico' | 'ereader' | null) || null,
    favorite: Boolean(record.favorite),
    startedAt: (record.started_at as string) ?? null,
    finishedAt: (record.finished_at as string) ?? null,
    deletedAt: (record.deleted_at as string) ?? null,
    updated: (record.updated as string) ?? undefined,
    _dirty: false,
  }
}

function toLocalReadingLog(record: ServerRecord) {
  return {
    id: String(record.id),
    space: String(record.space),
    syncId: String(record.sync_id),
    owner: String(record.owner),
    book: String(record.book),
    date: String(record.date).slice(0, 10),
    pages: Number(record.pages ?? 0),
    startPage: (record.start_page as number) ?? null,
    endPage: (record.end_page as number) ?? null,
    minutes: (record.minutes as number) ?? null,
    note: (record.note as string) ?? null,
    quote: (record.quote as string) ?? null,
    quotePage: (record.quote_page as number) ?? null,
    deletedAt: (record.deleted_at as string) ?? null,
    updated: (record.updated as string) ?? undefined,
    _dirty: false,
  }
}

/**
 * Returns the existing local record for the same logical record (syncId), so
 * the pull can merge into it instead of swapping ids/references under the user.
 */
async function findLocal<T extends { id: string; syncId: string }>(
  table: Table<T, string>,
  local: T,
): Promise<T | null> {
  const same = await table.filter((r) => r.syncId === local.syncId && r.id !== local.id).toArray()
  if (same.length === 0) return null
  for (const extra of same.slice(1)) await table.delete(extra.id)
  return same[0]!
}

/** Persists a pulled change into the local mirror, including tombstones. */
async function applyChange(change: PullChange): Promise<void> {
  const record = change.record as ServerRecord | null | undefined
  if (change.op === 'delete') {
    const deletedAt = change.deletedAt ?? new Date().toISOString()
    if (change.entity === 'books') await db.books.update(change.entityId, { deletedAt })
    else if (change.entity === 'user_books') await db.userBooks.update(change.entityId, { deletedAt })
    else if (change.entity === 'reading_logs') await db.readingLogs.update(change.entityId, { deletedAt })
    return
  }
  if (!record) return
  if (change.entity === 'books') {
    const local = toLocalBook(record)
    const existing = await findLocal(db.books, local)
    const merged = { ...local, id: existing?.id ?? local.id }
    const dups = await db.books
      .filter(
        (b) =>
          b.id !== merged.id &&
          b.space === local.space &&
          (local.externalId ? b.externalId === local.externalId : b.title === local.title),
      )
      .toArray()
    for (const d of dups) await db.books.delete(d.id)
    await db.books.put(merged)
  } else if (change.entity === 'user_books') {
    const local = toLocalUserBook(record)
    const existing = await findLocal(db.userBooks, local)
    // Keep the local book reference (the pulled `book` points to the server id).
    const merged = {
      ...local,
      id: existing?.id ?? local.id,
      book: existing?.book ?? local.book,
    }
    const dups = await db.userBooks.filter((b) => b.id !== merged.id && b.owner === local.owner && b.book === merged.book).toArray()
    for (const d of dups) await db.userBooks.delete(d.id)
    await db.userBooks.put(merged)
  } else if (change.entity === 'reading_logs') {
    const local = toLocalReadingLog(record)
    const existing = await findLocal(db.readingLogs, local)
    await db.readingLogs.put({ ...local, id: existing?.id ?? local.id, book: existing?.book ?? local.book })
  }
  // Other entities are not mirrored locally in this MVP.
}

/** Removes local mirror duplicates (same syncId stored twice) left by old bugs. */
async function dedupeLocalLogs(): Promise<void> {
  const outbox = await db.outbox.where('entity').equals('reading_logs').toArray()
  const pendingIds = new Set(outbox.map((o) => o.recordId))
  const all = await db.readingLogs.toArray()
  const bySync = new Map<string, typeof all>()
  for (const log of all) {
    const list = bySync.get(log.syncId) ?? []
    list.push(log)
    bySync.set(log.syncId, list)
  }
  for (const list of bySync.values()) {
    if (list.length < 2) continue
    const keep = list.find((l) => pendingIds.has(l.id)) ?? list.find((l) => !l._dirty) ?? list[0]!
    for (const log of list) {
      if (log.id !== keep.id) await db.readingLogs.delete(log.id)
    }
  }
}

export const useSyncStore = defineStore('sync', () => {
  const session = useSessionStore()
  const syncing = ref(false)
  const pendingCount = ref(0)
  const attempts = ref(0)
  const failedItems = ref<OutboxItem[]>([])
  const lastError = ref<string | null>(null)
  const lastSyncedAt = ref<string | null>(null)
  const cursor = ref<string>('0')

  function readCursor(): string {
    const key = cursorKeyFor(session.spaceId)
    cursor.value = (key ? localStorage.getItem(key) : null) ?? '0'
    return cursor.value
  }

  function writeCursor(value: string): void {
    cursor.value = value
    const key = cursorKeyFor(session.spaceId)
    if (key) localStorage.setItem(key, value)
  }

  watch(
    () => session.spaceId,
    () => readCursor(),
  )

  async function refreshPending(): Promise<void> {
    const items = await db.outbox.toArray()
    pendingCount.value = items.length
    attempts.value = items.reduce((max, item) => Math.max(max, item.attempts), 0)
    failedItems.value = items.filter((item) => item.attempts > 0 || item.lastError)
  }

  async function bootstrap(): Promise<void> {
    readCursor()
    await refreshPending()
    await dedupeLocalLogs()
  }

  /** Pushes the Outbox in order; successful items leave the queue (FR-027/028). */
  async function push(): Promise<void> {
    const items = await listOutbox()
    if (items.length === 0) return

    const operations = items.map((item) => ({
      entity: item.entity,
      op: item.op,
      syncId: item.syncId,
      recordId: item.recordId,
      space: item.space,
      payload: item.payload,
      updatedAt: item.updatedAt,
    }))

    const response = await apiFetch<PushResponse>('/api/sync/push', {
      method: 'POST',
      body: { operations },
    })

    for (const result of response.results) {
      const item = items.find((candidate) => candidate.syncId === result.syncId)
      if (!item || item.id === undefined) continue
      if (result.status === 'applied' || result.status === 'duplicate') {
        await settleOutbox(item.id)
      } else {
        await failOutbox(item.id, result.error ?? 'rejeitado')
      }
    }
  }

  /** Pulls deltas since this space's cursor and mirrors them locally. */
  async function pull(): Promise<void> {
    if (!session.spaceId) return
    const response = await apiFetch<PullResponse>('/api/sync/pull', {
      query: { since: readCursor(), limit: 200 },
    })
    for (const change of response.changes) {
      await applyChange(change)
    }
    await dedupeLocalLogs()
    writeCursor(response.cursor)
  }

  async function sync(): Promise<void> {
    if (syncing.value) return
    syncing.value = true
    lastError.value = null
    try {
      await push()
      await pull()
      lastSyncedAt.value = new Date().toISOString()
    } catch (error) {
      lastError.value = error instanceof Error ? error.message : String(error)
      try {
        useErrorsStore().logError('Sync', lastError.value)
      } catch {
        // ignore
      }
    } finally {
      await refreshPending()
      syncing.value = false
    }
  }

  async function retryItem(id: number): Promise<void> {
    await db.outbox.update(id, { attempts: 0, lastError: null })
    await sync()
  }

  async function retryAll(): Promise<void> {
    for (const item of failedItems.value) {
      if (item.id !== undefined) await db.outbox.update(item.id, { attempts: 0, lastError: null })
    }
    await sync()
  }

  async function discardItem(id: number): Promise<void> {
    await settleOutbox(id)
    await refreshPending()
  }

  /** Wipes local data (books/logs/outbox/caches) and re-downloads from server. */
  async function hardReset(): Promise<void> {
    await db.books.clear()
    await db.userBooks.clear()
    await db.readingLogs.clear()
    await db.outbox.clear()
    await db.coverCache.clear()
    await db.catalogCache.clear()
    localStorage.removeItem(CURSOR_KEY)
    writeCursor('0')
    await refreshPending()
    await sync()
  }

  return {
    syncing,
    pendingCount,
    attempts,
    failedItems,
    lastError,
    lastSyncedAt,
    cursor,
    bootstrap,
    refreshPending,
    push,
    pull,
    sync,
    retryItem,
    retryAll,
    discardItem,
    hardReset,
  }
})
