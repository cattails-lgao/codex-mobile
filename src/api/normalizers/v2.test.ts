import { describe, expect, it } from 'vitest'
import { normalizeThreadMessagesV2, readThreadInProgressFromResponse } from './v2'
import type { ThreadReadResponse, UserInput } from '../appServerDtos'

function threadReadResponseWithContent(content: ThreadReadResponse['thread']['turns'][number]['items'][number][]): ThreadReadResponse {
  return {
    thread: {
      id: 'thread-1',
      extra: null,
      sessionId: 'session-1',
      forkedFromId: null,
      parentThreadId: null,
      preview: 'Use a skill',
      ephemeral: false,
      section: null,
      sectionEnteredAt: null,
      projectId: null,
      historyMode: 'paginated',
      modelProvider: 'openai',
      model: null,
      reasoningEffort: null,
      createdAt: 1,
      updatedAt: 2,
      recencyAt: null,
      status: { type: 'idle' },
      path: null,
      cwd: '/tmp/project',
      cliVersion: 'test',
      source: 'appServer',
      canAcceptDirectInput: null,
      threadSource: null,
      agentNickname: null,
      agentRole: null,
      gitInfo: null,
      name: null,
      // round-130：0.160.1 起这三个字段是 Thread 的必填项。
      environments: null,
      originator: null,
      daybreakEnabled: null,
      daybreakProgramPropagationEnrolled: null,
      attachedToThreadId: null,
      turns: [{
        id: 'turn-1',
        clientTurnId: null,
        status: 'completed',
        itemsView: 'full',
        // round-157：0.162.1 起 Turn.rootTurnId 为必填（旧历史与 review/start 响应可为 null）。
        rootTurnId: null,
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
        items: content,
      }],
    },
    readState: null,
  }
}

describe('normalizeThreadMessagesV2', () => {
  it('preserves selected skill inputs on the rendered user message', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-1',
      content: [
        { type: 'text', text: 'Use the browser skill', text_elements: [] },
        { type: 'skill', name: 'browser-use:browser', path: '/Users/example/.codex/skills/browser/SKILL.md' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-1',
      role: 'user',
      text: 'Use the browser skill',
      skills: [{ name: 'browser-use:browser', path: '/Users/example/.codex/skills/browser/SKILL.md' }],
    })
  })

  it('renders skill-only user messages instead of dropping them as raw blocks', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-2',
      content: [
        { type: 'skill', name: 'composio-cli', path: '/Users/example/.codex/skills/composio-cli/SKILL.md' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-2',
      role: 'user',
      text: '',
      skills: [{ name: 'composio-cli', path: '/Users/example/.codex/skills/composio-cli/SKILL.md' }],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('surfaces attachment-only images (fileId) as visible ids instead of dropping them silently (round-137)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-3',
      content: [
        { type: 'image', fileId: 'file-abc' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-3',
      role: 'user',
      text: '',
      imageAttachmentIds: ['file-abc'],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('surfaces audio-only user messages as playable sources (round-138)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-audio',
      content: [
        { type: 'audio', url: 'data:audio/wav;base64,UklGRg==' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-audio',
      role: 'user',
      text: '',
      audioSources: ['data:audio/wav;base64,UklGRg=='],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('surfaces audio-fileId user messages as attachment placeholders (round-194)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-audio-file',
      content: [{ type: 'audio', fileId: 'file-audio-1' }],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-audio-file',
      role: 'user',
      text: '',
      audioAttachmentIds: ['file-audio-1'],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('maps a localAudio path onto the /codex-local-file proxy (round-138)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-local-audio',
      content: [{ type: 'localAudio', path: '/tmp/recording.m4a' }],
    }]))

    expect(messages[0]).toMatchObject({
      audioSources: ['/codex-local-file?path=%2Ftmp%2Frecording.m4a'],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('surfaces mention-only user messages as chips (round-138)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-mention',
      content: [{ type: 'mention', name: 'src/main.ts', path: '/repo/src/main.ts' }],
    }]))

    expect(messages[0]).toMatchObject({
      mentions: [{ name: 'src/main.ts', path: '/repo/src/main.ts' }],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('gives every UserInput variant a visible surface (none lands in rawBlocks, round-138)', () => {
    const variants: UserInput[] = [
      { type: 'text', text: 'hi', text_elements: [] },
      { type: 'image', url: 'data:image/png;base64,AA' },
      { type: 'image', fileId: 'file-abc' },
      { type: 'localImage', path: '/tmp/a.png' },
      { type: 'audio', url: 'https://example/a.wav' },
      { type: 'audio', fileId: 'file-audio' },
      { type: 'localAudio', path: '/tmp/a.m4a' },
      { type: 'skill', name: 's', path: '/tmp/SKILL.md' },
      { type: 'mention', name: 'm', path: '/tmp/m.ts' },
    ]

    for (const block of variants) {
      const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
        type: 'userMessage',
        clientId: null,
        id: 'user-variant',
        content: [block],
      }]))
      expect(messages, `variant ${block.type} should produce one message`).toHaveLength(1)
      expect(messages[0].isUnhandled, `variant ${block.type} should not be unhandled`).toBeUndefined()
    }
  })

  it('still prefers the inline url when an image block carries both url and fileId', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-4',
      content: [
        { type: 'image', url: 'https://example.com/a.png', fileId: 'file-abc' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0].images).toEqual(['https://example.com/a.png'])
    expect(messages[0].imageAttachmentIds).toBeUndefined()
  })

  it('decodes escaped heartbeat instructions without exposing raw XML', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'automation-user-1',
      content: [{
        type: 'text',
        text: `<heartbeat>
<automation_id>automation-1</automation_id>
<current_time_iso>2026-05-09T00:00:00.000Z</current_time_iso>
<instructions>
Reply with &lt;/instructions&gt; and A &amp; B
</instructions>
</heartbeat>`,
        text_elements: [],
      }],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'automation-user-1',
      role: 'user',
      text: 'Reply with </instructions> and A & B',
      isAutomationRun: true,
      automationDisplayName: 'automation-1',
    })
  })

  it('applies a base turn index for paged thread slices', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-3',
      content: [{ type: 'text', text: 'Paged message', text_elements: [] }],
    }]), 12)

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-3',
      turnId: 'turn-1',
      turnIndex: 12,
    })
  })

  it('renders failed turn errors as chat system messages', () => {
    const response = threadReadResponseWithContent([{
      type: 'userMessage',
      clientId: null,
      id: 'user-4',
      content: [{ type: 'text', text: 'hi', text_elements: [] }],
    }])
    response.thread.turns[0].status = 'failed'
    response.thread.turns[0].error = {
      message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header',
      codexErrorInfo: null,
      additionalDetails: null,
      misalignment: null,
    }

    const messages = normalizeThreadMessagesV2(response)

    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({
      id: 'turn-1-error',
      role: 'system',
      text: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header',
      messageType: 'turnError',
      turnId: 'turn-1',
      turnIndex: 0,
    })
  })

  it('uses turn index fallback ids for failed turns with blank ids', () => {
    const response = threadReadResponseWithContent([])
    response.thread.turns = [
      {
        id: '',
        clientTurnId: null,
        status: 'failed',
        itemsView: 'full',
        rootTurnId: null,
        error: {
          message: 'first failed turn',
          codexErrorInfo: null,
          additionalDetails: null,
          misalignment: null,
        },
        startedAt: null,
        completedAt: null,
        durationMs: null,
        items: [],
      },
      {
        id: '   ',
        clientTurnId: null,
        status: 'failed',
        itemsView: 'full',
        rootTurnId: null,
        error: {
          message: 'second failed turn',
          codexErrorInfo: null,
          additionalDetails: null,
          misalignment: null,
        },
        startedAt: null,
        completedAt: null,
        durationMs: null,
        items: [],
      },
    ]

    const messages = normalizeThreadMessagesV2(response, 8)

    expect(messages).toEqual([
      expect.objectContaining({
        id: 'turn-8-error',
        text: 'first failed turn',
        turnId: undefined,
        turnIndex: 8,
      }),
      expect.objectContaining({
        id: 'turn-9-error',
        text: 'second failed turn',
        turnId: undefined,
        turnIndex: 9,
      }),
    ])
  })

  it('maps contextCompaction items to the done compaction message', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'contextCompaction',
      id: 'compaction-item-1',
    }]))

    expect(messages).toEqual([
      {
        id: 'compaction-item-1',
        role: 'system',
        text: '',
        messageType: 'compaction.done',
        turnId: 'turn-1',
        turnIndex: 0,
      },
    ])
  })

  it('keeps compaction.done rows after a message reload', () => {
    const first = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'contextCompaction',
      id: 'compaction-item-2',
    }]))
    const second = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'contextCompaction',
      id: 'compaction-item-2',
    }]))

    expect(first[0]?.messageType).toBe('compaction.done')
    expect(second[0]?.id).toBe(first[0]?.id)
    expect(second[0]?.messageType).toBe('compaction.done')
  })

  it('keeps only the most recent compaction.done when several compactions happened', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'first reply', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'contextCompaction', id: 'compaction-1' },
      { type: 'agentMessage', moderation: null, id: 'agent-2', text: 'second reply', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'contextCompaction', id: 'compaction-2' },
      { type: 'agentMessage', moderation: null, id: 'agent-3', text: 'third reply', phase: null, memoryCitation: null, delivery: null, questions: null },
    ]))

    const compactionRows = messages.filter((message) => message.messageType === 'compaction.done')
    expect(compactionRows).toHaveLength(1)
    expect(compactionRows[0]?.id).toBe('compaction-2')
    expect(messages.map((message) => message.id)).toContain('agent-1')
    expect(messages.map((message) => message.id)).toContain('agent-2')
    expect(messages.map((message) => message.id)).toContain('agent-3')
  })

  it('drops whitespace-only agentMessage items (round-189: provider " " keep-alive rows)', () => {
    // 线上 01a1d55e 实测：上游 provider 在工具间隙吐 44 条 text=" " 的 assistant
    // message，物化成空白 agentMessage，渲染成一串空气泡。归一化必须丢弃它们，
    // 且不得误伤同轮里真正有内容的回复。
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', moderation: null, id: 'agent-blank-space', text: ' ', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'agentMessage', moderation: null, id: 'agent-blank-empty', text: '', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'agentMessage', moderation: null, id: 'agent-blank-newlines', text: ' \n\t ', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'agentMessage', moderation: null, id: 'agent-real', text: 'real reply', phase: null, memoryCitation: null, delivery: null, questions: null },
    ]))

    expect(messages.map((message) => message.id)).toEqual(['agent-real'])
  })

  it('moves the trailing compaction.done row after the turn user message (round-30)', () => {
    // 服务端把 contextCompaction 固定在 turn items 末尾，刷新后压缩块会跑到
    // 对话最后；归位后应紧跟该轮用户消息之后（压缩是 turn 边界动作）。
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'do the work', text_elements: [] }] },
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'I will work on it', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: '/tmp/project', processId: null, source: 'agent', pluginId: null, scriptPath: null, status: 'completed', exitCode: 0, aggregatedOutput: 'ok', commandActions: [], durationMs: 10 },
      { type: 'agentMessage', moderation: null, id: 'agent-2', text: 'All tests pass', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'contextCompaction', id: 'compaction-1' },
    ]))

    expect(messages.map((message) => message.id)).toEqual(['user-1', 'compaction-1', 'agent-1', 'cmd-1', 'agent-2'])
  })

  it('keeps the compaction.done row in place when no user message exists in the turn (round-30)', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'first reply', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'contextCompaction', id: 'compaction-1' },
    ]))

    expect(messages.map((message) => message.id)).toEqual(['agent-1', 'compaction-1'])
  })

  it('keeps work items in the persisted chronological order', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'do the work', text_elements: [] }] },
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'I will work on it', phase: null, memoryCitation: null, delivery: null, questions: null },
      { type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: '/tmp/project', processId: null, source: 'agent', pluginId: null, scriptPath: null, status: 'completed', exitCode: 0, aggregatedOutput: 'ok', commandActions: [], durationMs: 10 },
      { type: 'agentMessage', moderation: null, id: 'agent-2', text: 'All tests pass', phase: null, memoryCitation: null, delivery: null, questions: null },
    ]))

    const order = messages.map((message) => message.id)
    expect(order).toEqual(['user-1', 'agent-1', 'cmd-1', 'agent-2'])
    expect(messages.find((message) => message.id === 'cmd-1')?.messageType).toBe('commandExecution')
  })

  // round-76：桥层把超长命令输出截到 16KB 并落盘，`aggregatedOutputSpill` 是桥层
  // 附加字段（不在 app-server 协议里），所以字面量需要显式断言成 ThreadItem。
  type ThreadItemDto = ThreadReadResponse['thread']['turns'][number]['items'][number]

  it('carries the truncation spill note onto the command execution payload (round-76)', () => {
    const ref = 'a'.repeat(40)
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      {
        type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: '/tmp/project', processId: null,
        source: 'agent', pluginId: null, scriptPath: null, status: 'completed', exitCode: 0,
        aggregatedOutput: 'ok',
        aggregatedOutputSpill: { ref, totalBytes: 803_000, omittedBytes: 787_000 },
        commandActions: [], durationMs: 10,
      } as unknown as ThreadItemDto,
    ]))

    expect(messages[0]?.commandExecution?.outputSpill).toEqual({ ref, totalBytes: 803_000, omittedBytes: 787_000 })
  })

  it('omits the spill note when the output was not truncated', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: '/tmp/project', processId: null, source: 'agent', pluginId: null, scriptPath: null, status: 'completed', exitCode: 0, aggregatedOutput: 'ok', commandActions: [], durationMs: 10 },
    ]))

    expect(messages[0]?.commandExecution?.outputSpill).toBeUndefined()
  })

  it('ignores a malformed spill note', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      {
        type: 'commandExecution', id: 'cmd-1', command: 'npm test', cwd: '/tmp/project', processId: null,
        source: 'agent', pluginId: null, scriptPath: null, status: 'completed', exitCode: 0,
        aggregatedOutput: 'ok',
        aggregatedOutputSpill: { ref: 5, totalBytes: 'many', omittedBytes: 0 },
        commandActions: [], durationMs: 10,
      } as unknown as ThreadItemDto,
    ]))

    expect(messages[0]?.commandExecution?.outputSpill).toBeUndefined()
  })

  it('renders persisted reasoning items with summary and content', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'think hard', text_elements: [] }] },
      { type: 'reasoning', id: 'reason-1', summary: ['step one'], content: ['line one', 'line two'] },
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'done', phase: null, memoryCitation: null, delivery: null, questions: null },
    ]))

    expect(messages).toHaveLength(3)
    const reasoning = messages.find((message) => message.id === 'reason-1')
    expect(reasoning?.messageType).toBe('reasoning')
    expect(reasoning?.text).toBe('line one\nline two')
    expect(reasoning?.reasoning).toEqual({ summary: ['step one'], content: ['line one', 'line two'] })
    expect(messages.map((message) => message.id).indexOf('reason-1')).toBe(1)
  })

  it('renders persisted mcpToolCall items with a toolCall payload', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'use a tool', text_elements: [] }] },
      {
        type: 'mcpToolCall',
        id: 'tool-1',
        server: 'github',
        environmentId: null,
        tool: 'create_issue',
        status: 'completed',
        arguments: {},
        appContext: null,
        pluginId: null,
        readOnlyHint: null,
        mcpAppUi: null,
        result: { content: [], structuredContent: {}, _meta: null },
        error: null,
        durationMs: 42,
      },
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'opened', phase: null, memoryCitation: null, delivery: null, questions: null },
    ]))

    const tool = messages.find((message) => message.id === 'tool-1')
    expect(tool?.messageType).toBe('toolCall')
    expect(tool?.toolCall).toMatchObject({ server: 'github', tool: 'create_issue', status: 'completed', durationMs: 42 })
    expect(messages.map((message) => message.id).indexOf('tool-1')).toBe(1)
  })
})

describe('readThreadInProgressFromResponse', () => {
  it('treats active thread status objects as in progress', () => {
    const response = threadReadResponseWithContent([])
    ;(response.thread as unknown as { status: { type: string } }).status = { type: 'active' }

    expect(readThreadInProgressFromResponse(response)).toBe(true)
  })
})

describe('round-106: 0.157/0.159 field adoption', () => {
  it('attaches turn.startedAt lifecycle timestamps to every message of the turn', () => {
    const response = threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'hello', text_elements: [] }] },
      { type: 'agentMessage', moderation: null, id: 'agent-1', text: 'ok', phase: null, memoryCitation: null, delivery: null, questions: null },
    ])
    const turn = response.thread.turns[0] as unknown as { startedAt: number }
    // 秒口径（summary.createdAt 同单位）；>1e11 的毫秒口径同样要能解析。
    turn.startedAt = 1782213747

    const messages = normalizeThreadMessagesV2(response)

    expect(messages).toHaveLength(2)
    for (const message of messages) {
      expect(message.turnStartedAtIso).toBe(new Date(1782213747 * 1000).toISOString())
    }
  })

  it('omits turnStartedAtIso when the turn has no parseable startedAt', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', clientId: null, id: 'user-1', content: [{ type: 'text', text: 'hello', text_elements: [] }] },
    ]))

    expect(messages[0]?.turnStartedAtIso).toBeUndefined()
  })

  it('passes the thread creator identity (originator) through to UiThread', async () => {
    const { normalizeThreadSummaryV2 } = await import('./v2')
    const response = threadReadResponseWithContent([])
    ;(response.thread as unknown as { originator: unknown }).originator = 'codex_cli_rs'

    const uiThread = normalizeThreadSummaryV2(response)
    expect(uiThread.originator).toBe('codex_cli_rs')

    ;(response.thread as unknown as { originator: unknown }).originator = ''
    expect(normalizeThreadSummaryV2(response).originator).toBeNull()
  })
})
