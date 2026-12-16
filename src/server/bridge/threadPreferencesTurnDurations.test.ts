import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IncomingMessage } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handleThreadPreferencesHttpRequest } from './threadPreferencesRoutes'

// round-193：#22 回归。线上单次刷新发出 1377 条并发单条 PUT 后，服务端存档只剩
// 3 条——每个 PUT 都「读整份 state 文件 → 改一条 → 写回」，并发时互相覆盖（丢更新），
// 存档永远追不上本地 ⇒ 下次刷新再全量重发，永不复原。这里锁两条不变量：
// ① `entries` 批量 PUT 一次落盘全部增量；② 并发 PUT 串行化，任何一条都不丢。

const originalCodexHome = process.env.CODEX_HOME
let sandboxHome = ''

function createDeps(payload: unknown) {
  const responses: Array<{ statusCode: number; payload: unknown }> = []
  return {
    responses,
    deps: {
      setJson: (_res: unknown, statusCode: number, body: unknown) => {
        responses.push({ statusCode, payload: body })
      },
      readJsonBody: async () => payload,
      appServer: { rpc: async () => ({}) },
      getThreadSearchIndex: async () => ({ docsById: new Map() }),
    },
  }
}

async function request(method: string, payload: unknown) {
  const { responses, deps } = createDeps(payload)
  const handled = await handleThreadPreferencesHttpRequest(
    { method } as IncomingMessage,
    {} as never,
    new URL('http://127.0.0.1/codex-api/thread-turn-durations'),
    deps as never,
  )
  expect(handled).toBe(true)
  return responses[responses.length - 1]
}

async function readArchive(): Promise<Record<string, Record<string, number>>> {
  const response = await request('GET', null)
  return (response?.payload as { data?: Record<string, Record<string, number>> }).data ?? {}
}

describe('thread-turn-durations batch merge + write serialization (round-193)', () => {
  beforeEach(async () => {
    sandboxHome = await mkdtemp(join(tmpdir(), 'codex-turn-durations-'))
    process.env.CODEX_HOME = sandboxHome
  })

  afterEach(async () => {
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = originalCodexHome
    if (sandboxHome) await rm(sandboxHome, { recursive: true, force: true })
  })

  it('stores a whole batch in one PUT', async () => {
    const entries: Record<string, Record<string, number>> = {}
    for (let t = 0; t < 10; t += 1) {
      entries[`thread-${t}`] = {}
      for (let i = 0; i < 20; i += 1) entries[`thread-${t}`]![`turn-${i}`] = 1000 + i
    }
    const put = await request('PUT', { entries })
    expect(put?.statusCode).toBe(200)
    const archive = await readArchive()
    expect(Object.keys(archive)).toHaveLength(10)
    expect(archive['thread-3']?.['turn-7']).toBe(1007)
    expect(Object.keys(archive['thread-9'] ?? {})).toHaveLength(20)
  })

  it('keeps every concurrent single PUT and batch PUT (no lost updates)', async () => {
    const writes: Array<Promise<unknown>> = []
    for (let i = 0; i < 40; i += 1) {
      writes.push(request('PUT', { threadId: 'thread-a', turnId: `turn-${i}`, durationMs: 100 + i }))
    }
    const batchEntries: Record<string, Record<string, number>> = { 'thread-b': {} }
    for (let i = 0; i < 10; i += 1) batchEntries['thread-b']![`turn-${i}`] = 200 + i
    writes.push(request('PUT', { entries: batchEntries }))
    await Promise.all(writes)

    const archive = await readArchive()
    expect(Object.keys(archive['thread-a'] ?? {})).toHaveLength(40)
    expect(archive['thread-a']?.['turn-39']).toBe(139)
    expect(Object.keys(archive['thread-b'] ?? {})).toHaveLength(10)
    expect(archive['thread-b']?.['turn-9']).toBe(209)
  })
})
