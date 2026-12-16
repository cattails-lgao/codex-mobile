// round-191：线上「明明轮次已经结束，还是显示 Thinking」（刷新才恢复）。
//
// 现场证据链：15:04:11 收到 turn/completed 并收口（同秒的 rememberTurnDuration
// 只 PUT 了一条轮耗时）→ 15:04:15 / 15:04:22 两次 thread/read 之后客户端再无请求，
// Thinking 常驻到 15:11:10 刷新。唯一能把 inProgressById 重新点亮的就是 loadMessages
// 末尾的 `setThreadInProgress(threadId, detail.inProgress)`。因此：刚收口的轮次
// （轮摘要 turnId）之后，thread/read 快照仍报 inProgress=true 且快照里没有任何
// 「进行中的轮次」⇒ 视为陈旧响应，不得把线程点回进行中。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { UiMessage } from '../types/codex'
import { createDesktopMessageHistoryLoading, type MessageHistoryLoadingDeps } from './useDesktopMessageHistoryLoading'

const gatewayMocks = vi.hoisted(() => ({
  resumeThread: vi.fn(),
  getThreadDetail: vi.fn(),
  getOlderThreadMessages: vi.fn(),
}))

vi.mock('../api/codexGateway', () => ({ ...gatewayMocks }))

function installTestWindow() {
  const store = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
    },
    setTimeout: (fn: () => void, ms?: number) => globalThis.setTimeout(fn, Math.min(ms ?? 0, 5)) as unknown as number,
    clearTimeout: (id: number) => globalThis.clearTimeout(id),
  })
}

const THREAD_ID = 'thread-1'
const COMPLETED_TURN_ID = 'turn-done'

const MESSAGES: UiMessage[] = [
  { id: 'u1', role: 'user', text: '裁决完成了吗？', messageType: 'userMessage', turnId: COMPLETED_TURN_ID },
  { id: 'a1', role: 'assistant', text: '已完成', turnId: COMPLETED_TURN_ID },
]

function makeDeps(completedTurnId: string) {
  const persistedMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  const setThreadInProgress = vi.fn()
  const noop = vi.fn()
  const deps = {
    selectedThreadId: ref(THREAD_ID),
    error: ref(''),
    persistedMessagesByThreadId,
    liveAgentMessagesByThreadId: ref<Record<string, UiMessage[]>>({}),
    inProgressById: ref<Record<string, boolean>>({}),
    externalSessionByThreadId: ref<Record<string, unknown>>({}),
    // 已 resume 过 → 走 getThreadDetail（thread/read），即现场那条路径
    resumedThreadById: ref<Record<string, boolean>>({ [THREAD_ID]: true }),
    turnIndexByTurnIdByThreadId: ref<Record<string, Record<string, number>>>({}),
    turnErrorByThreadId: ref<Record<string, unknown>>({}),
    turnSummaryByThreadId: ref<Record<string, unknown>>(
      completedTurnId ? { [THREAD_ID]: { turnId: completedTurnId, durationMs: 22223 } } : {},
    ),
    activeTurnIdByThreadId: ref<Record<string, string>>({}),
    markThreadAsRead: noop,
    markThreadMessagesPersisted: noop,
    replaceTurnIndexLookupForThread: noop,
    rebindLiveFileChangeTurnIndices: noop,
    setPersistedMessagesForThread: (threadId: string, nextMessages: UiMessage[]) => {
      persistedMessagesByThreadId.value = {
        ...persistedMessagesByThreadId.value,
        [threadId]: nextMessages,
      }
    },
    setLiveAgentMessagesForThread: noop,
    clearLiveAgentMessagesForThread: noop,
    removeLiveCommandsPersistedIn: noop,
    removeLiveFileChangesPersistedIn: noop,
    setThreadInProgress,
    setThreadModelProviderId: noop,
    setThreadModelId: noop,
    resolveThreadModelForProvider: (_threadId: string, modelId: string) => modelId,
    hasThreadOwnModelSelection: () => false,
    clearTransientTurnErrorForThread: noop,
    clearCompletedTurnLiveState: noop,
    setTurnErrorForThread: noop,
    getFirstPersistedTurnId: () => '',
    currentThreadVersion: () => '',
  }
  return { deps: deps as unknown as MessageHistoryLoadingDeps, setThreadInProgress }
}

function detailWith(overrides: Record<string, unknown>) {
  return {
    model: 'gpt-5',
    modelProvider: 'litellm',
    messages: MESSAGES,
    inProgress: true,
    activeTurnId: '',
    hasMoreOlder: false,
    turnIndexByTurnId: { [COMPLETED_TURN_ID]: 0 },
    externalSession: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  installTestWindow()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('round-191 turn/completed 收口后的陈旧 inProgress 快照', () => {
  it('收口后 thread/read 仍报 inProgress 且无进行中轮次 ⇒ 不点亮 Thinking', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValue(detailWith({ inProgress: true, activeTurnId: '' }))
    const { deps, setThreadInProgress } = makeDeps(COMPLETED_TURN_ID)
    const loading = createDesktopMessageHistoryLoading(deps)

    await loading.loadMessages(THREAD_ID, { silent: true, force: true })

    expect(setThreadInProgress).toHaveBeenCalledWith(THREAD_ID, false)
  })

  it('收口后 thread/read 仍把同一轮标成进行中 ⇒ 同样视为陈旧', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValue(
      detailWith({ inProgress: true, activeTurnId: COMPLETED_TURN_ID }),
    )
    const { deps, setThreadInProgress } = makeDeps(COMPLETED_TURN_ID)
    const loading = createDesktopMessageHistoryLoading(deps)

    await loading.loadMessages(THREAD_ID, { silent: true, force: true })

    expect(setThreadInProgress).toHaveBeenCalledWith(THREAD_ID, false)
  })

  it('快照里有真正进行中的新轮次 ⇒ 照常点亮（不误伤）', async () => {
    const activeMessages: UiMessage[] = [
      ...MESSAGES,
      { id: 'u2', role: 'user', text: '继续', messageType: 'userMessage', turnId: 'turn-next' },
    ]
    gatewayMocks.getThreadDetail.mockResolvedValue(
      detailWith({
        messages: activeMessages,
        inProgress: true,
        activeTurnId: 'turn-next',
        turnIndexByTurnId: { [COMPLETED_TURN_ID]: 0, 'turn-next': 1 },
      }),
    )
    const { deps, setThreadInProgress } = makeDeps(COMPLETED_TURN_ID)
    const loading = createDesktopMessageHistoryLoading(deps)

    await loading.loadMessages(THREAD_ID, { silent: true, force: true })

    expect(setThreadInProgress).toHaveBeenCalledWith(THREAD_ID, true)
  })

  it('没有收口记录（新轮刚起 / 刷新后）⇒ 维持原语义', async () => {
    gatewayMocks.getThreadDetail.mockResolvedValue(detailWith({ inProgress: true, activeTurnId: '' }))
    const { deps, setThreadInProgress } = makeDeps('')
    const loading = createDesktopMessageHistoryLoading(deps)

    await loading.loadMessages(THREAD_ID, { silent: true, force: true })

    expect(setThreadInProgress).toHaveBeenCalledWith(THREAD_ID, true)
  })
})
