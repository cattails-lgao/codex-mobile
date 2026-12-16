import { asRecord, callRpc, readString } from './core'
import { CodexApiError, normalizeCodexApiError } from '../codexErrors'
import { resolveTurnPromptText } from '../../utils/turnPromptText'
import type {
  ConfigReadResponse,
  ModelListResponse,
  ThreadForkResponse,
  ThreadListResponse,
  ThreadReadResponse,
  ThreadResumeResponse,
  ThreadRevertResponse,
  ThreadStartResponse,
  ThreadTurnsListResponse,
  Turn,
} from '../appServerDtos'
import {
  isReasoningEffort,
  type CollaborationModeKind,
  type ReasoningEffort,
  type SpeedMode,
  type UiExternalSession,
  type UiMessage,
  type UiProjectGroup,
  type UiThread,
} from '../../types/codex'
import {
  normalizeThreadGroupsV2,
  normalizeThreadMessagesFromNewestFirstPages,
  normalizeThreadMessagesV2,
  normalizeThreadMessagesV2Progressive,
  normalizeThreadSummaryV2,
  readActiveTurnIdFromResponse,
  readExternalSessionFromResponse,
  readThreadInProgressFromResponse,
} from '../normalizers/v2'

type ThreadTurnIndexById = Record<string, number>

type CurrentModelConfig = {
  model: string
  providerId: string
  reasoningEffort: ReasoningEffort | ''
  speedMode: SpeedMode
}

type ResolvedCollaborationModeSettings = {
  model: string
  reasoningEffort: ReasoningEffort | null
}

type ProviderModelsResponse = {
  data?: unknown
  exclusive?: unknown
}

// AvailableModel is canonical in gateway/models.ts; threads keeps a private copy
// of the model cluster (getAvailableModels/getAvailableModelIds/getCurrentModelConfig)
// only for startThreadTurn's collaboration-mode resolution.
type AvailableModel = {
  id: string
  supportedReasoningEfforts: ReasoningEffort[] | null
  defaultReasoningEffort: ReasoningEffort | null
}

const INITIAL_THREAD_LIST_LIMIT = 50

const RESUME_THREAD_COALESCE_TTL_MS = 30_000
const recentResumeThreadById = new Map<string, Promise<ResumedThread>>()

// round-183：与 gateway/models.ts 同口径放宽到 12s（5s 在 app-server 忙时会
// 被前端 abort，Network 面板留下 net::ERR_ABORTED 红条而界面无提示）。
// ponytail: getCurrentModelConfig/getAvailableModelIds (and the model helpers they
// pull in) are cross-domain shared and belong in a future gateway/models.ts. They are
// duplicated here so threads.ts stays self-contained until that extraction lands.
const PROVIDER_MODELS_FETCH_TIMEOUT_MS = 12_000

export type ThreadGroupsPage = {
  groups: UiProjectGroup[]
  nextCursor: string | null
}

export type ThreadTurnPage = {
  messages: UiMessage[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  startTurnIndex: number
  turnIndexByTurnId: ThreadTurnIndexById
}

export type ResumedThread = {
  model: string
  modelProvider: string
  messages: UiMessage[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  turnIndexByTurnId: ThreadTurnIndexById
  externalSession: UiExternalSession | null
}

export type StartedThread = {
  threadId: string
  model: string
  modelProvider: string
}

export type ForkedThread = {
  threadId: string
  cwd: string
  model: string
  messages: UiMessage[]
}

export type FileAttachmentParam = { label: string; path: string; fsPath: string }

function normalizePlanModeReasoningEffort(value: ReasoningEffort | '' | null | undefined): ReasoningEffort | null {
  return value && value.length > 0 ? value : null
}

function normalizeCollaborationModeReasoningEffort(value: ReasoningEffort | '' | null | undefined): ReasoningEffort | null {
  return value && value.length > 0 ? value : null
}

function normalizeReasoningEffort(value: unknown): ReasoningEffort | '' {
  return isReasoningEffort(value) ? value : ''
}

function normalizeSpeedMode(value: unknown): SpeedMode {
  return typeof value === 'string' && value.trim().toLowerCase() === 'fast'
    ? 'fast'
    : 'standard'
}

function buildTurnIndexByTurnId(payload: Pick<ThreadReadResponse, 'thread'>, baseTurnIndex = 0): ThreadTurnIndexById {
  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  const lookup: ThreadTurnIndexById = {}

  for (let turnOffset = 0; turnOffset < turns.length; turnOffset += 1) {
    const turnIndex = baseTurnIndex + turnOffset
    const turn = turns[turnOffset]
    if (typeof turn?.id !== 'string' || turn.id.length === 0) continue
    lookup[turn.id] = turnIndex
  }

  return lookup
}

function readThreadTurnStartIndex(payload: Pick<ThreadReadResponse, 'thread'>): number {
  const record = asRecord(payload)
  const raw = record?.threadTurnStartIndex
  return Math.max(0, Math.floor(typeof raw === 'number' ? raw : 0))
}

function normalizeThreadIdFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>

  const thread = record.thread
  if (thread && typeof thread === 'object') {
    const threadId = (thread as Record<string, unknown>).id
    if (typeof threadId === 'string' && threadId.length > 0) {
      return threadId
    }
  }
  return ''
}

function normalizeThreadCwdFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>

  const thread = record.thread
  if (thread && typeof thread === 'object') {
    const cwd = (thread as Record<string, unknown>).cwd
    if (typeof cwd === 'string' && cwd.length > 0) {
      return cwd
    }
  }
  return ''
}

function normalizeThreadModelFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const model = (payload as Record<string, unknown>).model
  return typeof model === 'string' ? model.trim() : ''
}

function normalizeThreadModelProviderFromPayload(payload: unknown): string {
  const record = asRecord(payload)
  if (!record) return ''
  const modelProvider = readString(record.modelProvider)?.trim() ?? ''
  if (modelProvider) return modelProvider
  const thread = asRecord(record.thread)
  return readString(thread?.modelProvider)?.trim() ?? ''
}

function extractLocalImagePathFromUrl(value: string): string | null {
  if (!value) return null
  try {
    const parsed = new URL(value, 'http://localhost')
    if (parsed.pathname !== '/codex-local-image') return null
    const path = parsed.searchParams.get('path')?.trim() ?? ''
    return path.length > 0 ? path : null
  } catch {
    return null
  }
}

function buildTextWithAttachments(
  prompt: string,
  files: FileAttachmentParam[],
): string {
  if (files.length === 0) return prompt
  let prefix = '# Files mentioned by the user:\n'
  for (const f of files) {
    prefix += `\n## ${f.label}: ${f.path}\n`
  }
  return `${prefix}\n## My request for Codex:\n\n${prompt}\n`
}

function fileNameFromPath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  return segments.at(-1) ?? normalized
}

async function fetchProviderModelIds(providerId?: string): Promise<{ ids: string[], exclusive: boolean } | null> {
  try {
    const normalizedProviderId = providerId?.trim() ?? ''
    const url = normalizedProviderId
      ? `/codex-api/provider-models?provider=${encodeURIComponent(normalizedProviderId)}`
      : '/codex-api/provider-models'
    const response = await fetch(url, {
      signal: AbortSignal.timeout(PROVIDER_MODELS_FETCH_TIMEOUT_MS),
    })
    let providerPayload: ProviderModelsResponse | null = null
    try {
      providerPayload = await response.json() as ProviderModelsResponse
    } catch {
      providerPayload = null
    }

    if (response.ok && Array.isArray(providerPayload?.data)) {
      return {
        ids: providerPayload.data
          .map((candidate) => typeof candidate === 'string' ? candidate.trim() : '')
          .filter((candidate, index, candidates): candidate is string =>
            candidate.length > 0 && candidates.indexOf(candidate) === index),
        exclusive: providerPayload.exclusive === true,
      }
    }
  } catch {
    // Keep Codex usable when the provider-models endpoint is unavailable.
  }
  return null
}

function normalizeAvailableModel(value: unknown): AvailableModel | null {
  const record = asRecord(value)
  if (!record) return null
  const id = readString(record.id ?? record.model)?.trim() ?? ''
  if (!id) return null

  const rawEfforts = record.supportedReasoningEfforts ?? record.supported_reasoning_efforts
  const supportedReasoningEfforts = Array.isArray(rawEfforts)
    ? rawEfforts.flatMap((candidate) => {
        const option = asRecord(candidate)
        const effort = option
          ? option.reasoningEffort ?? option.reasoning_effort ?? option.effort
          : candidate
        return isReasoningEffort(effort) ? [effort] : []
      }).filter((effort, index, efforts) => efforts.indexOf(effort) === index)
    : null
  const rawDefault = record.defaultReasoningEffort ?? record.default_reasoning_effort

  return {
    id,
    supportedReasoningEfforts,
    defaultReasoningEffort: isReasoningEffort(rawDefault) ? rawDefault : null,
  }
}

function providerAvailableModel(id: string): AvailableModel {
  return {
    id,
    supportedReasoningEfforts: null,
    defaultReasoningEffort: null,
  }
}

async function getAvailableModels(options: { includeProviderModels?: boolean; requireProviderModels?: boolean; providerId?: string } = {}): Promise<AvailableModel[]> {
  const shouldIncludeProviderModels = options.includeProviderModels !== false
  const providerModels = shouldIncludeProviderModels ? await fetchProviderModelIds(options.providerId) : null

  if (providerModels?.exclusive || options.requireProviderModels) {
    return (providerModels?.ids ?? []).map(providerAvailableModel)
  }

  const payload = await callRpc<ModelListResponse>('model/list', {})
  const models: AvailableModel[] = []
  for (const row of payload.data) {
    const model = normalizeAvailableModel(row)
    if (!model || models.some((candidate) => candidate.id === model.id)) continue
    models.push(model)
  }

  if (!shouldIncludeProviderModels || !providerModels) return models

  for (const id of providerModels.ids) {
    if (!models.some((candidate) => candidate.id === id)) models.push(providerAvailableModel(id))
  }
  return models
}

async function getAvailableModelIds(options: { includeProviderModels?: boolean; requireProviderModels?: boolean; providerId?: string } = {}): Promise<string[]> {
  return (await getAvailableModels(options)).map((model) => model.id)
}

async function getCurrentModelConfig(): Promise<CurrentModelConfig> {
  const payload = await callRpc<ConfigReadResponse>('config/read', {})
  const model = payload.config.model ?? ''
  const providerId = typeof payload.config.model_provider === 'string' ? payload.config.model_provider : ''
  const reasoningEffort = normalizeReasoningEffort(payload.config.model_reasoning_effort)
  const speedMode = normalizeSpeedMode(payload.config.service_tier)
  return { model, providerId, reasoningEffort, speedMode }
}

async function resolveCollaborationModeSettings(
  mode: CollaborationModeKind,
  model?: string,
  effort?: ReasoningEffort,
): Promise<ResolvedCollaborationModeSettings> {
  const explicitModel = model?.trim() ?? ''
  if (explicitModel) {
    return {
      model: explicitModel,
      reasoningEffort: mode === 'plan'
        ? normalizePlanModeReasoningEffort(effort)
        : normalizeCollaborationModeReasoningEffort(effort),
    }
  }

  let currentConfig: CurrentModelConfig | null = null
  try {
    currentConfig = await getCurrentModelConfig()
  } catch {
    currentConfig = null
  }

  const configuredModel = currentConfig?.model.trim() ?? ''
  if (configuredModel) {
    return {
      model: configuredModel,
      reasoningEffort: mode === 'plan'
        ? normalizePlanModeReasoningEffort(effort ?? currentConfig?.reasoningEffort)
        : normalizeCollaborationModeReasoningEffort(effort ?? currentConfig?.reasoningEffort),
    }
  }

  let availableModelIds: string[] = []
  try {
    availableModelIds = await getAvailableModelIds()
  } catch {
    availableModelIds = []
  }

  const fallbackModel = availableModelIds.find((candidate) => candidate.trim().length > 0)?.trim() ?? ''
  if (fallbackModel) {
    return {
      model: fallbackModel,
      reasoningEffort: mode === 'plan'
        ? normalizePlanModeReasoningEffort(effort ?? currentConfig?.reasoningEffort)
        : normalizeCollaborationModeReasoningEffort(effort ?? currentConfig?.reasoningEffort),
    }
  }

  throw new Error(`${mode === 'plan' ? 'Plan' : 'Default'} mode requires an available model. Wait for models to load and try again.`)
}

async function getThreadGroupsPageV2(cursor: string | null, limit: number): Promise<ThreadGroupsPage> {
  const payload = await callRpc<ThreadListResponse>('thread/list', {
    archived: false,
    limit,
    sortKey: 'updated_at',
    modelProviders: [],
    cursor,
  })
  return {
    groups: normalizeThreadGroupsV2(payload),
    nextCursor: typeof payload.nextCursor === 'string' && payload.nextCursor.length > 0
      ? payload.nextCursor
      : null,
  }
}

async function getThreadMessagesV2(threadId: string): Promise<UiMessage[]> {
  const payload = await callRpc<ThreadReadResponse>('thread/read', {
    threadId,
    includeTurns: true,
  })
  return normalizeThreadMessagesV2(payload, readThreadTurnStartIndex(payload))
}

async function getThreadSummaryV2(threadId: string): Promise<UiThread> {
  const payload = await callRpc<ThreadReadResponse>('thread/read', {
    threadId,
    includeTurns: false,
  })
  return normalizeThreadSummaryV2(payload)
}

async function getThreadDetailV2(threadId: string): Promise<{
  model: string
  modelProvider: string
  messages: UiMessage[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  turnIndexByTurnId: ThreadTurnIndexById
  externalSession: UiExternalSession | null
}> {
  const payload = await callRpc<ThreadReadResponse>('thread/read', {
    threadId,
    includeTurns: true,
  })
  const startTurnIndex = readThreadTurnStartIndex(payload)
  const normalized = normalizeThreadMessagesV2(payload, startTurnIndex)
  return {
    model: normalizeThreadModelFromPayload(payload),
    modelProvider: normalizeThreadModelProviderFromPayload(payload),
    messages: normalized,
    inProgress: readThreadInProgressFromResponse(payload),
    activeTurnId: readActiveTurnIdFromResponse(payload),
    hasMoreOlder: startTurnIndex > 0,
    turnIndexByTurnId: buildTurnIndexByTurnId(payload, startTurnIndex),
    externalSession: readExternalSessionFromResponse(payload),
  }
}

async function getOlderThreadMessagesV2(threadId: string, beforeTurnId: string, limit = 10): Promise<ThreadTurnPage> {
  const params = new URLSearchParams({
    threadId,
    beforeTurnId,
    limit: String(limit),
  })
  const response = await fetch(`/codex-api/thread-turn-page?${params.toString()}`)
  if (!response.ok) {
    throw new Error(`Older thread page request failed with ${response.status}`)
  }
  const payload = await response.json() as {
    result?: ThreadReadResponse
    hasMoreOlder?: unknown
    startTurnIndex?: unknown
    olderTurnsUnavailable?: unknown
  }
  // round-102 P0：app-server 不实现 thread/turns/list（codex-cli 0.158.0）时，
  // 路由返回该边界而不是回落全量水合（那会挂死）。带码抛出让上层把本线程的
  // 「还有更早消息」标记收敛为 false，避免每次上翻都重试。
  // round-130 复测：0.160.1 已实现该方法，路由改走真正的有界页，此边界不再出现。
  if (payload.olderTurnsUnavailable === true) {
    throw new CodexApiError('当前 codex-cli 版本暂不支持加载更早的消息', {
      code: 'older_turns_unavailable',
      method: 'thread/turns/list',
    })
  }
  if (!payload.result) {
    throw new Error('Older thread page response did not include a thread result')
  }
  const startTurnIndex = Math.max(0, Math.floor(typeof payload.startTurnIndex === 'number' ? payload.startTurnIndex : 0))

  return {
    messages: normalizeThreadMessagesV2(payload.result, startTurnIndex),
    inProgress: readThreadInProgressFromResponse(payload.result),
    activeTurnId: readActiveTurnIdFromResponse(payload.result),
    hasMoreOlder: payload.hasMoreOlder === true,
    startTurnIndex,
    turnIndexByTurnId: buildTurnIndexByTurnId(payload.result, startTurnIndex),
  }
}

export async function getThreadGroups(): Promise<UiProjectGroup[]> {
  try {
    return (await getThreadGroupsPageV2(null, INITIAL_THREAD_LIST_LIMIT)).groups
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to load thread groups', 'thread/list')
  }
}

export async function getThreadGroupsPage(
  cursor: string | null = null,
  limit = INITIAL_THREAD_LIST_LIMIT,
): Promise<ThreadGroupsPage> {
  try {
    return await getThreadGroupsPageV2(cursor, limit)
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to load thread groups', 'thread/list')
  }
}

export async function getThreadMessages(threadId: string): Promise<UiMessage[]> {
  try {
    return await getThreadMessagesV2(threadId)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/read')
  }
}

export async function getThreadSummary(threadId: string): Promise<UiThread> {
  try {
    return await getThreadSummaryV2(threadId)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/read')
  }
}

export async function getThreadDetail(threadId: string): Promise<{
  model: string
  modelProvider: string
  messages: UiMessage[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  turnIndexByTurnId: ThreadTurnIndexById
  externalSession: UiExternalSession | null
}> {
  try {
    return await getThreadDetailV2(threadId)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/read')
  }
}

export async function getOlderThreadMessages(threadId: string, beforeTurnId: string, limit?: number): Promise<ThreadTurnPage> {
  try {
    return await getOlderThreadMessagesV2(threadId, beforeTurnId, limit)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load earlier messages for thread ${threadId}`, 'thread/read')
  }
}

// round-76：命令块默认折叠，桥层只内联 16KB 并把溢出落盘；用户展开后主动
// 点「查看完整输出」时按不透明句柄取回完整文本。
export async function getCommandOutputText(ref: string): Promise<string> {
  const params = new URLSearchParams({ ref })
  const response = await fetch(`/codex-api/command-output?${params.toString()}`)
  if (!response.ok) {
    throw new Error(`Command output request failed with ${response.status}`)
  }
  const payload = await response.json() as { text?: unknown }
  return typeof payload.text === 'string' ? payload.text : ''
}

export async function resumeThread(
  threadId: string,
  onPartialMessages?: (messages: UiMessage[]) => void,
): Promise<ResumedThread> {
  const existing = recentResumeThreadById.get(threadId)
  if (existing) return existing

  const promise = (async () => {
    const payload = await callRpc<ThreadResumeResponse>('thread/resume', { threadId })
    const startTurnIndex = readThreadTurnStartIndex(payload)
    // round-178：传 onPartialMessages 时走渐进归一化（先最新一片上屏，余量分帧补齐）；
    // 合并命中（recentResumeThreadById）时回调不重放——调用方 loadMessages 自带去重。
    const messages = await normalizeThreadMessagesV2Progressive(payload, startTurnIndex, onPartialMessages)
    return {
      model: normalizeThreadModelFromPayload(payload),
      modelProvider: normalizeThreadModelProviderFromPayload(payload),
      messages,
      inProgress: readThreadInProgressFromResponse(payload),
      activeTurnId: readActiveTurnIdFromResponse(payload),
      hasMoreOlder: startTurnIndex > 0,
      turnIndexByTurnId: buildTurnIndexByTurnId(payload, startTurnIndex),
      externalSession: readExternalSessionFromResponse(payload),
    }
  })()

  recentResumeThreadById.set(threadId, promise)
  const hardEvictionTimer = globalThis.setTimeout(() => {
    if (recentResumeThreadById.get(threadId) === promise) {
      recentResumeThreadById.delete(threadId)
    }
  }, RESUME_THREAD_COALESCE_TTL_MS)
  void promise.finally(() => {
    globalThis.clearTimeout(hardEvictionTimer)
    globalThis.setTimeout(() => {
      if (recentResumeThreadById.get(threadId) === promise) {
        recentResumeThreadById.delete(threadId)
      }
    }, 2000)
  }).catch(() => undefined)
  return promise
}

export async function archiveThread(threadId: string): Promise<void> {
  await callRpc('thread/archive', { threadId })
}

export async function unarchiveThread(threadId: string): Promise<void> {
  await callRpc('thread/unarchive', { threadId })
}

export async function compactThread(threadId: string): Promise<void> {
  await callRpc('thread/compact/start', { threadId })
}

export async function renameThread(threadId: string, threadName: string): Promise<void> {
  await callRpc('thread/name/set', { threadId, name: threadName })
}

// round-185：`thread/revert` 之后补水每页的轮次数。20 轮在线上 181MB 线程上约
// 4MB / 1.8s，峰值约为「一次要 100 轮」的 1/5。
const REVERT_HYDRATE_PAGE_TURNS = 20
// 与 app-server 单页钳制上限一致（round-104：limit 给多大都只回 100 轮）。
const REVERT_HYDRATE_MAX_TURNS = 100

// round-106：codex 0.156 起已移除废弃的 `thread/rollback`（#44915），0.159 上对任何
// 线程都只剩 `thread/revert {threadId, beforeTurnId}` 一条回退路径，legacy 按轮数回滚
// 不再存在。`beforeTurnId` 为要移除的首个轮次 id：
// 服务端会丢弃该轮及其后所有轮次，保留其之前的对话前缀。
export async function revertThread(threadId: string, beforeTurnId: string): Promise<UiMessage[]> {
  // round-74：paginated 的 thread/revert 返回体 `thread.turns` 恒为空，只带
  // turnsBackwardsCursor；直接 normalize 会把空数组当裁剪结果，前端列表先被清空再
  // 触发全量重灌（可见的「刷新」）。改用返回的游标去 thread/turns/list 增量 hydrate
  // 裁剪后的历史——游标天然指向裁剪后保留历史的末尾，无需自行计算。
  const payload = await callRpc<ThreadRevertResponse>('thread/revert', { threadId, beforeTurnId })
  let cursor = readString(payload.turnsBackwardsCursor) ?? ''
  if (!cursor) return []

  // round-185：**分批**补水，不再一次性索要 200 轮全量 items。
  // 线上那条 181MB 线程上，单条 `{limit: 200, itemsView: "full"}`（app-server 钳到
  // 100 轮）响应 20.6MB / 9.1s，桥侧堆峰值 +245MB；与同时进行的 `thread/read`
  // 叠加就是 19:47 / 21:57 那两次 core dump 的同类形态。按
  // REVERT_HYDRATE_PAGE_TURNS 分页取回、逐页归一化后立刻丢掉原始图，峰值从
  // 「整段保留历史」降到「一页」，而**返回的消息列表逐位不变**
  // （等价性见 normalizers/v2 的 normalizeThreadMessagesFromNewestFirstPages 与
  //  threads.revertHydration.test.ts）。
  const pages: unknown[][] = []
  let hydratedTurns = 0
  while (cursor && hydratedTurns < REVERT_HYDRATE_MAX_TURNS) {
    const page = await callRpc<ThreadTurnsListResponse>('thread/turns/list', {
      threadId,
      cursor,
      sortDirection: 'desc',
      limit: Math.min(REVERT_HYDRATE_PAGE_TURNS, REVERT_HYDRATE_MAX_TURNS - hydratedTurns),
      itemsView: 'full',
    })
    const turns = Array.isArray(page.data) ? page.data : []
    if (turns.length === 0) break
    pages.push(turns)
    hydratedTurns += turns.length
    cursor = readString(page.nextCursor) ?? ''
  }
  // round-79：desc 分页返回 newest-first（实测确认），归一化按输入顺序保序并按输入
  // 顺序递增 turnIndex——直接消费会把整段保留历史倒序渲染。分页版归一化器负责逐页
  // 反转 + turnIndex 平移 + 末尾跨轮修正，与「一次性全量 normalize」逐位一致。
  return normalizeThreadMessagesFromNewestFirstPages(pages, asRecord(payload.thread) ?? {})
}

// round-141：回退前的权威校验。取服务端**最新一页**轮次 id，并告知这一页是否就是
// 全部轮次（`itemsView: "notLoaded"` 只回 id，实测一页 ~625B / 14ms，见
// bridge/threadTurnPage.ts 的量测）。
//
// 为什么需要它：前端的本地持久化消息缓存并不是服务端镜像（silent 刷新走 preserveMissing
// 合并 + 版本未变时整体复用，见 rollbackSelectedThread 的说明），服务端已删除的轮次可以
// 长期留在列表里。把这类轮次的 id 当 beforeTurnId 发出去，服务端只会回「不存在」。
//
// 调用方只有在 `complete === true`（这一页没有 nextCursor，即它**就是**全部轮次）时才
// 允许把「id 不在列表里」判定为「服务端没有该轮」：app-server 把一页钳到 100 条
// （round-104 实测，见 TURN_LIST_SERVER_PAGE_CLAMP），线程更大时只看第一页无法定论。
export async function listThreadTurnIdPage(
  threadId: string,
): Promise<{ turnIds: string[]; complete: boolean }> {
  const payload = await callRpc<ThreadTurnsListResponse>('thread/turns/list', {
    threadId,
    limit: 10000,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
  })
  const rows = Array.isArray(payload.data) ? payload.data : []
  const turnIds = rows
    .map((row) => readString(asRecord(row)?.id))
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  return { turnIds, complete: !readString(payload.nextCursor) }
}

// round-106：0.159 新增 `thread/items/list` 锚点分页（#48151）——按 item 而非轮次
// 拉取线程内容。协议形状（scripts/probe-items-page.cjs 已固化）：默认页 25 条、
// 记录为 `{turnId, item}`、`nextCursor` 续链；resume 载荷另带 itemsBackwardsCursor。
// 目前仅暴露有界单页能力，供超大单轮的 item 级懒加载按需接线，尚未进入消息流水线。
export type ThreadItemEntry = {
  id: string | null
  turnId: string | null
  item: Record<string, unknown> | null
}

export type ThreadItemsPage = {
  entries: ThreadItemEntry[]
  nextCursor: string | null
}

export async function listThreadItemsPage(
  threadId: string,
  options: { cursor?: string; limit?: number; sortDirection?: 'asc' | 'desc' } = {},
): Promise<ThreadItemsPage> {
  const params: Record<string, unknown> = {
    threadId,
    limit: options.limit ?? 25,
    sortDirection: options.sortDirection ?? 'asc',
  }
  if (options.cursor) params.cursor = options.cursor
  const payload = await callRpc<Record<string, unknown>>('thread/items/list', params)
  const data = Array.isArray(payload.data) ? payload.data : []
  const entries = data.map((row) => {
    const record = asRecord(row) ?? {}
    const item = asRecord(record.item)
    return {
      id: readString(record.id) ?? readString(item?.id),
      turnId: readString(record.turnId),
      item,
    }
  })
  return { entries, nextCursor: readString(payload.nextCursor) }
}

export async function startThread(cwd?: string, model?: string): Promise<StartedThread> {
  try {
    const params: Record<string, unknown> = {}
    if (typeof cwd === 'string' && cwd.trim().length > 0) {
      params.cwd = cwd.trim()
    }
    if (typeof model === 'string' && model.trim().length > 0) {
      params.model = model.trim()
    }
    const payload = await callRpc<ThreadStartResponse>('thread/start', params)
    const threadId = normalizeThreadIdFromPayload(payload)
    if (!threadId) {
      throw new Error('thread/start did not return a thread id')
    }
    return {
      threadId,
      model: normalizeThreadModelFromPayload(payload),
      modelProvider: normalizeThreadModelProviderFromPayload(payload),
    }
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to start a new thread', 'thread/start')
  }
}

export async function forkThread(threadId: string): Promise<ForkedThread>
export async function forkThread(threadId: string, options: { beforeTurnId: string }): Promise<ForkedThread>
export async function forkThread(threadId: string, cwd: string | undefined, model: string | undefined): Promise<StartedThread>
export async function forkThread(
  threadId: string,
  cwdOrOptions?: string | { beforeTurnId?: string },
  model?: string,
): Promise<StartedThread | ForkedThread> {
  // 批 4（round-168）：第二参为对象 ⇒ 「fork 历史并持久化」模式，可带 beforeTurnId
  // （上游 schema：fork before 该轮、**剔除该轮及其后所有轮次**；不能与 last_turn_id 同用）。
  // 第二参为字符串/缺省 ⇒ 原「起新线程」模式，行为不变。
  const persistMode = cwdOrOptions === undefined || (typeof cwdOrOptions === 'object' && cwdOrOptions !== null)
  if (persistMode) {
    const beforeTurnId =
      cwdOrOptions && typeof cwdOrOptions === 'object' ? (cwdOrOptions.beforeTurnId ?? '').trim() : ''
    try {
      const payload = await callRpc<ThreadForkResponse & ThreadReadResponse & { thread?: { id?: string; cwd?: string } }>('thread/fork', {
        threadId,
        persistExtendedHistory: true,
        ...(beforeTurnId ? { beforeTurnId } : {}),
      })
      const forkedThreadId = normalizeThreadIdFromPayload(payload)
      if (!forkedThreadId) {
        throw new Error('thread/fork did not return a thread id')
      }
      return {
        threadId: forkedThreadId,
        cwd: normalizeThreadCwdFromPayload(payload),
        model: normalizeThreadModelFromPayload(payload),
        messages: normalizeThreadMessagesV2(payload, readThreadTurnStartIndex(payload)),
      }
    } catch (error) {
      throw normalizeCodexApiError(error, `Failed to fork thread ${threadId}`, 'thread/fork')
    }
  }

  try {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) {
      throw new Error('thread/fork requires threadId')
    }
    const params: Record<string, unknown> = {
      threadId: normalizedThreadId,
    }
    if (typeof cwdOrOptions === 'string' && cwdOrOptions.trim().length > 0) {
      params.cwd = cwdOrOptions.trim()
    }
    if (typeof model === 'string' && model.trim().length > 0) {
      params.model = model.trim()
    }
    const payload = await callRpc<ThreadForkResponse>('thread/fork', params)
    const nextThreadId = normalizeThreadIdFromPayload(payload)
    if (!nextThreadId) {
      throw new Error('thread/fork did not return a thread id')
    }
    return {
      threadId: nextThreadId,
      model: normalizeThreadModelFromPayload(payload),
      modelProvider: normalizeThreadModelProviderFromPayload(payload),
    }
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to fork thread ${threadId}`, 'thread/fork')
  }
}

// round-105：turn/start 与 turn/steer 共用的输入构建。返回 input 数组与去重后的
// 附件列表（turn/start 需要 params.attachments；turn/steer 无 attachments 字段，
// 附件已并入文本与 localImage 输入项）。
function buildTurnInputParts(
  text: string,
  imageUrls: string[],
  skills?: Array<{ name: string; path: string }>,
  fileAttachments: FileAttachmentParam[] = [],
): { input: Array<Record<string, unknown>>; dedupedFileAttachments: FileAttachmentParam[] } {
  const localImageAttachments: FileAttachmentParam[] = []
  for (const imageUrl of imageUrls) {
    const localImagePath = extractLocalImagePathFromUrl(imageUrl.trim())
    if (!localImagePath) continue
    localImageAttachments.push({
      label: fileNameFromPath(localImagePath),
      path: localImagePath,
      fsPath: localImagePath,
    })
  }
  const allFileAttachments = [...fileAttachments, ...localImageAttachments]
  const dedupedFileAttachments = allFileAttachments.filter((entry, index) =>
    allFileAttachments.findIndex((candidate) => candidate.fsPath === entry.fsPath) === index)
  const finalText = buildTextWithAttachments(
    resolveTurnPromptText(text, dedupedFileAttachments, imageUrls),
    dedupedFileAttachments,
  )
  const input: Array<Record<string, unknown>> = [{ type: 'text', text: finalText }]
  for (const imageUrl of imageUrls) {
    const normalizedUrl = imageUrl.trim()
    if (!normalizedUrl) continue
    const localImagePath = extractLocalImagePathFromUrl(normalizedUrl)
    if (localImagePath) {
      input.push({
        type: 'localImage',
        path: localImagePath,
      })
      continue
    }
    input.push({
      type: 'image',
      url: normalizedUrl,
      image_url: normalizedUrl,
    })
  }
  if (skills) {
    for (const skill of skills) {
      input.push({ type: 'skill', name: skill.name, path: skill.path })
    }
  }
  return { input, dedupedFileAttachments }
}

/**
 * round-140：客户端提交 id。app-server 把它原样回写进该条 `userMessage.clientId`
 * （0.161.0 实测：`thread/read`、`thread/turns/list`、thread_history 库都带）。
 * UI 判别「用户本人发的消息」与「多代理投递管线写入的消息」全靠它。
 *
 * 不用 `crypto.randomUUID`：非安全上下文（http://<lan-ip>）下该方法不存在，
 * 而本 UI 需要在这种部署形态下可用；回退分支仍产出 v4 形态的随机串。
 */
function createClientUserMessageId(): string {
  const globalCrypto = typeof globalThis === 'undefined' ? undefined : globalThis.crypto
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    try {
      return globalCrypto.randomUUID()
    } catch {
      // 非安全上下文下 randomUUID 会抛，落到下面的回退分支。
    }
  }
  const hexDigits = '0123456789abcdef'
  let out = ''
  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      out += '-'
      continue
    }
    if (index === 14) {
      out += '4'
      continue
    }
    const value = Math.floor(Math.random() * 16)
    out += index === 19 ? hexDigits[(value & 0x3) | 0x8] : hexDigits[value]
  }
  return out
}

export async function startThreadTurn(
  threadId: string,
  text: string,
  imageUrls: string[] = [],
  model?: string,
  effort?: ReasoningEffort,
  skills?: Array<{ name: string; path: string }>,
  fileAttachments: FileAttachmentParam[] = [],
  collaborationMode?: CollaborationModeKind,
  turnTrigger?: string,
): Promise<string> {
  try {
    const normalizedModel = model?.trim() ?? ''
    const { input, dedupedFileAttachments } = buildTurnInputParts(text, imageUrls, skills, fileAttachments)
    const attachments = dedupedFileAttachments.map((f) => ({ label: f.label, path: f.path, fsPath: f.fsPath }))
    const params: Record<string, unknown> = {
      threadId,
      input,
      // round-140：带上客户端提交 id，服务端会回写成 userMessage.clientId。
      clientUserMessageId: createClientUserMessageId(),
    }
    // 批 4（round-169）：turn/start.turnTrigger 是上游的「发起方分类」自由字符串
    // （schema: string|null，steering 场景被忽略）。桌面端编辑重发用
    // 'edit_user_message'；仅在有值时携带，普通发送保持不带该键。
    if (typeof turnTrigger === 'string' && turnTrigger.trim().length > 0) {
      params.turnTrigger = turnTrigger.trim()
    }
    if (attachments.length > 0) params.attachments = attachments
    if (normalizedModel) {
      params.model = normalizedModel
    }
    if (typeof effort === 'string' && effort.length > 0) {
      params.effort = effort
    }
    if (collaborationMode) {
      const collaborationModeSettings = await resolveCollaborationModeSettings(collaborationMode, normalizedModel, effort)
      params.collaborationMode = {
        mode: collaborationMode,
        settings: {
          model: collaborationModeSettings.model,
          reasoning_effort: collaborationModeSettings.reasoningEffort,
          developer_instructions: null,
        },
      }
    }
    const payload = await callRpc<{ turn?: Turn }>('turn/start', params)
    return typeof payload?.turn?.id === 'string' ? payload.turn.id.trim() : ''
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to start turn for thread ${threadId}`, 'turn/start')
  }
}

// round-105 P2：显式 mid-turn steering（codex app-server `turn/steer`，stable）。
// `expectedTurnId` 是服务端前置条件：不匹配当前活跃 turn 即失败（轮次恰好完成的
// 竞态会得到干净错误而不是静默开新轮）；当前 turn 不可转向（/review、/compact）
// 时返回 `cannot steer a ... turn` / `ActiveTurnNotSteerable`。steering 继承活跃
// turn 的 model/effort 设置，故参数里没有它们。返回实际 turnId。
export async function steerThreadTurn(
  threadId: string,
  expectedTurnId: string,
  text: string,
  imageUrls: string[] = [],
  skills?: Array<{ name: string; path: string }>,
  fileAttachments: FileAttachmentParam[] = [],
): Promise<string> {
  const normalizedThreadId = threadId.trim()
  const normalizedTurnId = expectedTurnId.trim()
  try {
    const { input } = buildTurnInputParts(text, imageUrls, skills, fileAttachments)
    const payload = await callRpc<{ turnId?: string }>('turn/steer', {
      threadId: normalizedThreadId,
      input,
      expectedTurnId: normalizedTurnId,
      // round-140：steer 同样回写 clientId（0.161.0 实测），保证本次改动后
      // 「同一 turn 内第 2 条 userMessage」不会再被当成代理注记。
      clientUserMessageId: createClientUserMessageId(),
    })
    return typeof payload?.turnId === 'string' && payload.turnId.trim().length > 0
      ? payload.turnId.trim()
      : normalizedTurnId
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to steer turn for thread ${normalizedThreadId}`, 'turn/steer')
  }
}

export async function interruptThreadTurn(threadId: string, turnId?: string): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalizedTurnId = turnId?.trim() || ''
  if (!normalizedThreadId) return

  try {
    if (!normalizedTurnId) {
      throw new Error('turn/interrupt requires turnId')
    }
    await callRpc('turn/interrupt', { threadId: normalizedThreadId, turnId: normalizedTurnId })
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to interrupt turn for thread ${normalizedThreadId}`, 'turn/interrupt')
  }
}