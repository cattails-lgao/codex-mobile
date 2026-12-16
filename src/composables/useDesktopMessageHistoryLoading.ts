// Message-history read request + cache ownership sliced out of
// useDesktopState()'s closure. This module owns the per-thread load cache
// (loaded/loadedVersion/hasMoreOlder/loadingOlder flags) and the request
// coalescing maps, plus the read functions that fetch and hydrate a thread's
// messages. Write-side orchestration (setPersistedMessagesForThread, live
// writes, turn-index rebinding, model resolution, turn errors) stays in
// useDesktopState and is injected via a narrow deps object so this module
// stays cycle-free. Only read requests and cache ownership move here; the
// live-turn / final-summary / realtime write flows are untouched.
import { ref, type Ref } from 'vue'
import { CodexApiError } from '../api/codexErrors'
import { getOlderThreadMessages, getThreadDetail, resumeThread } from '../api/codexGateway'
import type { UiExternalSession, UiMessage } from '../types/codex'
import {
  hasOptimisticUserMessages,
  mergeMessages,
  omitKey,
  pruneThreadStateMap,
  removeRedundantLiveAgentMessages,
  type TurnErrorState,
  type TurnSummaryState,
} from './useDesktopStateUtils'
import { readThreadMessageSnapshot, saveThreadMessageSnapshot } from './useDesktopStatePersistence'

const RECENT_THREAD_MESSAGE_LOAD_REUSE_MS = 2000

// round-191：快照里最后一条轮次的 turnId。优先取轮次索引里 index 最大的（有界快照
// 的轮次顺序以它为准）；索引缺失时退回末条消息的 turnId；都取不到返回空串（无法判断）。
export function latestSnapshotTurnId(
  turnIndexByTurnId: Record<string, number>,
  messages: UiMessage[],
): string {
  let latestId = ''
  let latestIndex = Number.NEGATIVE_INFINITY
  for (const [turnId, index] of Object.entries(turnIndexByTurnId)) {
    if (typeof index !== 'number' || !Number.isFinite(index)) continue
    if (index >= latestIndex) {
      latestIndex = index
      latestId = turnId
    }
  }
  if (latestId) return latestId
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const turnId = messages[i]?.turnId
    if (typeof turnId === 'string' && turnId.trim()) return turnId.trim()
  }
  return ''
}

export interface MessageHistoryLoadingDeps {
  selectedThreadId: Ref<string>
  error: Ref<string>
  persistedMessagesByThreadId: Ref<Record<string, UiMessage[]>>
  liveAgentMessagesByThreadId: Ref<Record<string, UiMessage[]>>
  inProgressById: Ref<Record<string, boolean>>
  externalSessionByThreadId: Ref<Record<string, UiExternalSession | null>>
  resumedThreadById: Ref<Record<string, boolean>>
  turnIndexByTurnIdByThreadId: Ref<Record<string, Record<string, number>>>
  turnErrorByThreadId: Ref<Record<string, TurnErrorState>>
  // round-191：刚由 turn/completed 收口的轮次（轮摘要只在收口时写入、新轮开始时清空），
  // 用于识别「那一轮已经结束，但随后的 thread/read 快照仍说 inProgress」的陈旧响应。
  turnSummaryByThreadId: Ref<Record<string, TurnSummaryState>>
  activeTurnIdByThreadId: Ref<Record<string, string>>

  markThreadAsRead: (threadId: string) => void
  markThreadMessagesPersisted: (threadId: string, messages: UiMessage[]) => void
  replaceTurnIndexLookupForThread: (threadId: string, nextLookup: Record<string, number>) => void
  rebindLiveFileChangeTurnIndices: (threadId: string) => void
  setPersistedMessagesForThread: (threadId: string, nextMessages: UiMessage[]) => void
  setLiveAgentMessagesForThread: (threadId: string, nextMessages: UiMessage[]) => void
  clearLiveAgentMessagesForThread: (threadId: string) => void
  removeLiveCommandsPersistedIn: (threadId: string, persistedMessages: UiMessage[]) => void
  removeLiveFileChangesPersistedIn: (threadId: string, persistedMessages: UiMessage[]) => void
  setThreadInProgress: (threadId: string, nextInProgress: boolean) => void
  setThreadModelProviderId: (threadId: string, providerId: string) => void
  setThreadModelId: (threadId: string, modelId: string) => void
  resolveThreadModelForProvider: (threadId: string, modelId: string, providerId: string) => string
  // round-87：线程详情的 model 只用于「初始化本线程没有显式选择」的情形。
  hasThreadOwnModelSelection: (threadId: string) => boolean
  clearTransientTurnErrorForThread: (threadId: string) => void
  clearCompletedTurnLiveState: (threadId: string) => void
  setTurnErrorForThread: (
    threadId: string,
    message: string | null,
    options?: { transient?: boolean },
  ) => void
  getFirstPersistedTurnId: (threadId: string) => string
  currentThreadVersion: (threadId: string) => string
}

export function createDesktopMessageHistoryLoading(deps: MessageHistoryLoadingDeps) {
  const loadedVersionByThreadId = ref<Record<string, string>>({})
  const loadedMessagesByThreadId = ref<Record<string, boolean>>({})
  const hasMoreOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const loadingOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const isLoadingMessages = ref(false)

  // round-101 P1：打开超大旧线程（首触全量水合可到秒级~分钟级）期间要给一句
  // 慢加载提示。注意首开路径全部以 silent:true 调 loadMessages，isLoadingMessages
  // 不会置真——慢开信号必须由这里自己发：网络工作真正开始后计时，超过阈值把
  // slowOpenThreadId 指向该线程，完成即清除（换线程重新计时，前线程不累计）。
  const SLOW_OPEN_HINT_DELAY_MS = 5000
  const slowOpenThreadId = ref<string | null>(null)
  let slowOpenHintTimer = 0
  let slowOpenPendingThreadId: string | null = null

  function clearSlowOpenHint(): void {
    if (slowOpenHintTimer) {
      clearTimeout(slowOpenHintTimer)
      slowOpenHintTimer = 0
    }
    slowOpenPendingThreadId = null
    slowOpenThreadId.value = null
  }

  function beginSlowOpenHintTimer(threadId: string): void {
    clearSlowOpenHint()
    slowOpenPendingThreadId = threadId
    slowOpenHintTimer = window.setTimeout(() => {
      slowOpenHintTimer = 0
      slowOpenThreadId.value = slowOpenPendingThreadId
    }, SLOW_OPEN_HINT_DELAY_MS)
  }

  const loadMessagePromiseByThreadId = new Map<string, Promise<void>>()
  const lastMessageLoadAtByThreadId = new Map<string, number>()
  const lastMessageLoadFailureAtByThreadId = new Map<string, number>()
  let loadingIndicatorCount = 0

  /**
   * round-179：把快照保存推到首帧 paint 之后执行（rAF → setTimeout ⇒ 至少画完一帧）。
   * 写入前做一次「尾部仍在本地」的复核：延迟窗口内若发生回退（回退会删尾部轮次并
   * 清快照），这里就不再写回，避免「回退后刷新又回来」的旧 bug 以异步形式复活。
   */
  function scheduleThreadMessageSnapshotSave(
    threadId: string,
    messages: UiMessage[],
    turnIndexByTurnId: Record<string, number>,
    hasMoreOlder: boolean,
  ): void {
    const tailId = messages[messages.length - 1]?.id
    if (!tailId) return
    const run = () => {
      const current = deps.persistedMessagesByThreadId.value[threadId] ?? []
      if (!current.some((message) => message.id === tailId)) return
      saveThreadMessageSnapshot(threadId, messages, turnIndexByTurnId, hasMoreOlder)
    }
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        window.setTimeout(run, 0)
      })
      return
    }
    setTimeout(run, 0)
  }

  async function loadMessages(threadId: string, options: { silent?: boolean; force?: boolean } = {}) {
    if (!threadId) {
      return
    }
    const recentLoadFailure =
      Date.now() - (lastMessageLoadFailureAtByThreadId.get(threadId) ?? 0) < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS
    if (deps.turnErrorByThreadId.value[threadId]?.transient && (options.silent === true || recentLoadFailure)) {
      return
    }

    const existingLoad = loadMessagePromiseByThreadId.get(threadId)
    if (existingLoad && options.force !== true) {
      await existingLoad
      return
    }

    const alreadyLoaded = loadedMessagesByThreadId.value[threadId] === true
    const shouldShowLoading = options.silent !== true && !alreadyLoaded
    if (shouldShowLoading) {
      loadingIndicatorCount += 1
      isLoadingMessages.value = true
    }
    beginSlowOpenHintTimer(threadId)

    const loadPromise = (async () => {
      try {
      const version = deps.currentThreadVersion(threadId)
      const loadedVersion = loadedVersionByThreadId.value[threadId] ?? ''
      const loadedRecently =
        Date.now() - (lastMessageLoadAtByThreadId.get(threadId) ?? 0) < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS
      const canReuseLoadedMessages =
        options.force === true
          ? false
          : alreadyLoaded &&
          (
            loadedRecently ||
            (
              (version.length === 0 || loadedVersion === version) &&
              deps.inProgressById.value[threadId] !== true
            )
          )

      if (canReuseLoadedMessages) {
        deps.markThreadAsRead(threadId)
        return
      }

      // round-178：「先上屏」快照——RPC 返回前先把上一次加载的内容立即画出来
      // （纯优化：仅当本地尚无历史、线程不在进行中、有快照时）。RPC 返回后既有
      // merge 按消息 id 去重覆盖，服务端真相为准；线程进行中不快照（流式尾部
      // 不该用旧内容垫底）。快照保存失败（配额/隐私模式）静默退回旧加载路径。
      if (!alreadyLoaded && deps.inProgressById.value[threadId] !== true) {
        const existingPersisted = deps.persistedMessagesByThreadId.value[threadId] ?? []
        if (existingPersisted.length === 0) {
          const snapshot = readThreadMessageSnapshot(threadId)
          if (snapshot) {
            deps.setPersistedMessagesForThread(threadId, snapshot.messages)
            if (Object.keys(snapshot.turnIndexByTurnId).length > 0) {
              deps.replaceTurnIndexLookupForThread(threadId, snapshot.turnIndexByTurnId)
            }
            // 快照上屏期间也要有「加载更早」入口，否则 RPC 回来前用户看不到任何
            // 上翻能力（hasMoreOlder 由真实加载结果覆盖，快照值只作过渡）。
            if (snapshot.hasMoreOlder) {
              hasMoreOlderMessagesByThreadId.value = {
                ...hasMoreOlderMessagesByThreadId.value,
                [threadId]: true,
              }
            }
          }
        }
      }

      const needsResume = deps.resumedThreadById.value[threadId] !== true
      const resumedThread = needsResume
        ? await resumeThread(threadId, (partial) => {
          // round-178：渐进归一化——最新 30 轮先上屏，余量分帧补齐（每片让出
          // 主线程一次）；load 尾部既有 merge 再做最终收敛。
          deps.setPersistedMessagesForThread(threadId, partial)
        })
        : null
      const detail = resumedThread ?? await getThreadDetail(threadId)

      if (detail.modelProvider) {
        deps.setThreadModelProviderId(threadId, detail.modelProvider)
      }
      if (detail.model && !deps.hasThreadOwnModelSelection(threadId)) {
        // round-87：此前这里无条件用服务端 model 覆盖：用户在本线程切了模型但还没
        // 发送就刷新/重开线程，选择会被服务端旧值改回去（连同一并失效的上下文窗口
        // 也白失效）。判据只认「线程自身键」：含新线程兜底的宽判据会把落在裸
        // `__new-thread__` 键上的默认值算成本线程的选择，挡住应有的初始化。
        deps.setThreadModelId(threadId, deps.resolveThreadModelForProvider(threadId, detail.model, detail.modelProvider))
      }
      if (resumedThread) {
        deps.resumedThreadById.value = {
          ...deps.resumedThreadById.value,
          [threadId]: true,
        }
      }

      const {
        messages: nextMessages,
        inProgress: reportedInProgress,
        activeTurnId: reportedActiveTurnId,
        turnIndexByTurnId,
      } = detail
      // round-191：线上现场（15:04:11 收到 turn/completed 并收口 → 15:04:15/15:04:22
      // 两次 thread/read 又把线程点回 Thinking，直到刷新才恢复）。turn/completed 已
      // 确认结束的轮次（轮摘要 turnId）之后，thread/read 快照仍报 inProgress=true 且
      // 快照里没有任何「进行中的轮次」（activeTurnId 为空、或仍是刚结束的那一轮）⇒
      // 视为服务端状态陈旧，不得把已收口的线程重新点亮。新轮开始时轮摘要被清空
      // （turn/started / 发送），判据自然失效，不会挡住真正在跑的新轮。
      const completedTurnId = deps.turnSummaryByThreadId.value[threadId]?.turnId ?? ''
      const snapshotTailTurnId = latestSnapshotTurnId(turnIndexByTurnId, nextMessages)
      const staleInProgressAfterCompletedTurn =
        reportedInProgress === true &&
        completedTurnId.length > 0 &&
        (reportedActiveTurnId === '' || reportedActiveTurnId === completedTurnId) &&
        (snapshotTailTurnId === '' || snapshotTailTurnId === completedTurnId)
      const inProgress = reportedInProgress === true && !staleInProgressAfterCompletedTurn
      const activeTurnId = inProgress ? reportedActiveTurnId : ''
      // round-132：非 silent 刷新（前台恢复 / 账号刷新 / selectThread）遇到服务端答
      // 「0 条」时，下面这行 preserveMissing 为假 → mergeMessages 直接把本地历史整体
      // 替换成空数组（它只在 preserveMissing 为真时保留缺失项）。而桥层有三条会把
      // 「取不到内容」当成「线程没有内容」的通道：materialization pending 兜底、
      // 空缓存快照、有界读把一页空数组当作线程真的没有轮次；其中前两条还会顺手带上
      // status=inProgress。两个效果叠加就是用户报的「Thinking 的时候整个消息列表都
      // 不见了」：列表被清空，只剩一个 Thinking 浮层，且此时 isLoadingMessages 为假
      // （非 silent 且已加载过），App.vue 的 lastStableFilteredMessages 兜底不生效。
      // 判据：本地有历史而服务端答空 → 视为可疑响应，保留本地历史并留痕，不把界面
      // 交给空响应；真正空线程（本地也为空）不受影响，行为不变。
      const previousPersisted = deps.persistedMessagesByThreadId.value[threadId] ?? []
      const suspiciousEmptyResponse = nextMessages.length === 0 && previousPersisted.length > 0
      if (suspiciousEmptyResponse) {
        console.warn(
          `[thread-load] ${threadId}: server returned 0 messages while ${previousPersisted.length} are persisted locally; keeping local history`,
        )
      }
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: detail.hasMoreOlder === true,
      }
      deps.markThreadMessagesPersisted(threadId, nextMessages)
      if (!suspiciousEmptyResponse) {
        // 空快照同样没有轮次，整体覆盖会让保留下来的消息失去轮次索引（轮次耗时 /
        // 轮次摘要 / 计划归档都按 turnId 查这张表）。既然已判定这张快照不可信，
        // 就不让它覆盖本地索引。
        deps.replaceTurnIndexLookupForThread(threadId, turnIndexByTurnId)
      }
      deps.rebindLiveFileChangeTurnIndices(threadId)
      const mergedMessages = mergeMessages(previousPersisted, nextMessages, {
        preserveMissing:
          options.silent === true ||
          hasOptimisticUserMessages(previousPersisted) ||
          suspiciousEmptyResponse,
      })
      deps.setPersistedMessagesForThread(threadId, mergedMessages)

      const previousLiveAgent = deps.liveAgentMessagesByThreadId.value[threadId] ?? []
      if (inProgress) {
        const nextLiveAgent = removeRedundantLiveAgentMessages(previousLiveAgent, nextMessages)
        deps.setLiveAgentMessagesForThread(threadId, nextLiveAgent)
      } else {
        deps.clearLiveAgentMessagesForThread(threadId)
      }
      deps.removeLiveCommandsPersistedIn(threadId, nextMessages)
      deps.removeLiveFileChangesPersistedIn(threadId, nextMessages)

      loadedMessagesByThreadId.value = {
        ...loadedMessagesByThreadId.value,
        [threadId]: true,
      }
      lastMessageLoadAtByThreadId.set(threadId, Date.now())
      lastMessageLoadFailureAtByThreadId.delete(threadId)
      // round-178：加载成功即更新快照（供下次打开先上屏）。空响应不可信时不覆盖；
      // 进行中的线程跳过（流式尾部变化快，省去无谓的序列化）。
      // round-179：保存推到首帧 paint 之后 —— 大线程整表序列化实测 ~150ms，同步跑会
      // 把首屏整体推迟同样的量；快照只是「为下次打开」的优化，不该占首屏预算。
      if (!suspiciousEmptyResponse && !inProgress) {
        scheduleThreadMessageSnapshotSave(threadId, mergedMessages, turnIndexByTurnId, detail.hasMoreOlder === true)
      }

      if (version) {
        loadedVersionByThreadId.value = {
          ...loadedVersionByThreadId.value,
          [threadId]: version,
        }
      }
      deps.setThreadInProgress(threadId, inProgress)
      if (detail.externalSession) {
        deps.externalSessionByThreadId.value = {
          ...deps.externalSessionByThreadId.value,
          [threadId]: detail.externalSession,
        }
      }
      deps.clearTransientTurnErrorForThread(threadId)
      if (activeTurnId) {
        deps.activeTurnIdByThreadId.value = {
          ...deps.activeTurnIdByThreadId.value,
          [threadId]: activeTurnId,
        }
      } else if (deps.activeTurnIdByThreadId.value[threadId]) {
        deps.activeTurnIdByThreadId.value = omitKey(deps.activeTurnIdByThreadId.value, threadId)
      }
      if (!inProgress) {
        deps.clearCompletedTurnLiveState(threadId)
      }
      deps.markThreadAsRead(threadId)
      } catch (unknownError) {
        const message = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
        if (deps.selectedThreadId.value === threadId) {
          deps.setTurnErrorForThread(threadId, message, { transient: true })
        }
        lastMessageLoadFailureAtByThreadId.set(threadId, Date.now())
        throw unknownError
      } finally {
      if (shouldShowLoading) {
        loadingIndicatorCount = Math.max(0, loadingIndicatorCount - 1)
        if (loadingIndicatorCount === 0) {
          isLoadingMessages.value = false
        }
      }
      }
    })().finally(() => {
      if (slowOpenPendingThreadId === threadId) clearSlowOpenHint()
      loadMessagePromiseByThreadId.delete(threadId)
    })

    loadMessagePromiseByThreadId.set(threadId, loadPromise)
    await loadPromise
  }

  async function loadOlderMessages(threadId: string = deps.selectedThreadId.value): Promise<void> {
    if (!threadId) return
    if (loadingOlderMessagesByThreadId.value[threadId] === true) return
    if (hasMoreOlderMessagesByThreadId.value[threadId] !== true) return

    const beforeTurnId = deps.getFirstPersistedTurnId(threadId)
    if (!beforeTurnId) {
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: false,
      }
      return
    }

    loadingOlderMessagesByThreadId.value = {
      ...loadingOlderMessagesByThreadId.value,
      [threadId]: true,
    }

    try {
      const page = await getOlderThreadMessages(threadId, beforeTurnId)
      const previousPersisted = deps.persistedMessagesByThreadId.value[threadId] ?? []
      const mergedMessages = mergeMessages(page.messages, previousPersisted, { preserveMissing: true })
      deps.setPersistedMessagesForThread(threadId, mergedMessages)
      deps.replaceTurnIndexLookupForThread(threadId, {
        ...(deps.turnIndexByTurnIdByThreadId.value[threadId] ?? {}),
        ...page.turnIndexByTurnId,
      })
      deps.rebindLiveFileChangeTurnIndices(threadId)
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: page.hasMoreOlder,
      }
    } catch (loadError) {
      // round-102 P0：app-server 不实现 thread/turns/list（codex-cli 0.158.0）时
      // 上翻是终态不可用——收敛 hasMoreOlder 停止重试，仅提示一次边界，其余失败
      // 保持原行为（hasMoreOlder 不动，滚动可重试）。
      // round-130 复测：0.160.1 已实现该方法，故上面的终态分支只对旧二进制可达。
      if (loadError instanceof CodexApiError && loadError.code === 'older_turns_unavailable') {
        hasMoreOlderMessagesByThreadId.value = {
          ...hasMoreOlderMessagesByThreadId.value,
          [threadId]: false,
        }
      }
      deps.error.value = loadError instanceof Error ? loadError.message : 'Failed to load earlier messages'
      throw loadError
    } finally {
      loadingOlderMessagesByThreadId.value = {
        ...loadingOlderMessagesByThreadId.value,
        [threadId]: false,
      }
    }
  }

  async function ensureThreadMessagesLoaded(threadId: string, options: { silent?: boolean } = {}): Promise<void> {
    if (!threadId) return
    if (loadedMessagesByThreadId.value[threadId] === true) return
    if (options.silent === true && deps.turnErrorByThreadId.value[threadId]?.transient) return
    await loadMessages(threadId, options)
  }

  function pruneMessageHistoryState(activeThreadIds: Set<string>): void {
    loadedMessagesByThreadId.value = pruneThreadStateMap(loadedMessagesByThreadId.value, activeThreadIds)
    loadedVersionByThreadId.value = pruneThreadStateMap(loadedVersionByThreadId.value, activeThreadIds)
  }

  return {
    ensureThreadMessagesLoaded,
    hasMoreOlderMessagesByThreadId,
    isLoadingMessages,
    loadMessages,
    loadOlderMessages,
    loadedMessagesByThreadId,
    loadedVersionByThreadId,
    loadingOlderMessagesByThreadId,
    pruneMessageHistoryState,
    slowOpenThreadId,
  }
}