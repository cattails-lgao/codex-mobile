import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildWorkspaceRootsProjectOrderState,
  collectWorkspaceRootPathsForProjectRemoval,
  filterGroupsByWorkspaceRoots,
  findAdjacentThreadId,
  mergeLiveMessages,
  mergePersistedReasoning,
  mergeThreadMessageStreams,
  removeThreadFromGroups,
  isThreadUnreadByLastRead,
  useDesktopState,
} from './useDesktopState'
import type { UiProjectGroup } from '../types/codex'
import type { AvailableModel, WorkspaceRootsState } from '../api/codexGateway'

const gatewayMocks = vi.hoisted(() => ({
  archiveThread: vi.fn(),
  compactThread: vi.fn(),
  forkThread: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAvailableCollaborationModes: vi.fn(),
  getAvailableModels: vi.fn(),
  getCurrentModelConfig: vi.fn(),
  getPendingServerRequests: vi.fn(),
  getSkillsList: vi.fn(),
  getThreadDetail: vi.fn(),
  getThreadGroupsPage: vi.fn(),
  getThreadQueueState: vi.fn(),
  getThreadTitleCache: vi.fn(),
  getWorkspaceRootsState: vi.fn(),
  generateThreadTitle: vi.fn(),
  getThreadReasoningArchive: vi.fn(),
  persistThreadReasoningArchive: vi.fn(),
  // round-65 的轮耗时镜像导出。此前漏在 mock 外：turn/completed 的耗时按真实墙钟
  // 计算（completedAtMs - startedAtMs），同毫秒完成时走不到落盘分支、测试侥幸通过，
  // 并发跑时必跨毫秒 → 调用到这个未 mock 的导出 → vitest 抛
  // "No persistThreadTurnDuration export is defined on the mock"。补全后与机器负载无关。
  // round-193：单条 PUT 改为批量 PUT（persistThreadTurnDurations）。
  persistThreadTurnDurations: vi.fn(),
  interruptThreadTurn: vi.fn(),
  listHooks: vi.fn(),
  // round-141：回退前的服务端轮次存在性探针（见 rollbackSelectedThread）。
  listThreadTurnIdPage: vi.fn(),
  persistThreadTitle: vi.fn(),
  renameThread: vi.fn(),
  replyToServerRequest: vi.fn(),
  resumeThread: vi.fn(),
  revertThreadFileChanges: vi.fn(),
  revertThread: vi.fn(),
  setCodexSpeedMode: vi.fn(),
  setThreadQueueState: vi.fn(),
  setWorkspaceRootsState: vi.fn(),
  startThread: vi.fn(),
  startThreadTurn: vi.fn(),
  steerThreadTurn: vi.fn(),
  subscribeCodexNotifications: vi.fn(),
}))

vi.mock('../api/codexGateway', () => ({
  ...gatewayMocks,
  getBackgroundThreadListLimit: vi.fn(() => 100),
  pickCodexRateLimitSnapshot: vi.fn(() => null),
}))

function thread(id: string, cwd: string, options: { hasWorktree?: boolean; historyMode?: 'legacy' | 'paginated' } = {}) {
  return {
    id,
    title: id,
    projectName: cwd ? cwd.split('/').at(-1) || cwd : 'Projectless',
    cwd,
    hasWorktree: options.hasWorktree ?? false,
    historyMode: options.historyMode,
    createdAtIso: '2026-04-28T00:00:00.000Z',
    updatedAtIso: '2026-04-28T00:00:00.000Z',
    preview: '',
    unread: false,
    inProgress: false,
  }
}

function modelsWithoutReasoning(...ids: string[]): AvailableModel[] {
  return ids.map((id) => ({
    id,
    supportedReasoningEfforts: null,
    defaultReasoningEffort: null,
  }))
}

function installTestWindow(initialStorage: Record<string, string> = {}) {
  const store = new Map(Object.entries(initialStorage))
  vi.stubGlobal('window', {
    localStorage: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key)
      }),
    },
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  gatewayMocks.getThreadQueueState.mockResolvedValue({})
  gatewayMocks.getThreadTitleCache.mockResolvedValue({ titles: {} })
  gatewayMocks.getWorkspaceRootsState.mockRejectedValue(new Error('no workspace roots state'))
  // round-141：默认给「不可定论」（complete: false）⇒ 回退照旧放行，既有用例不受影响。
  gatewayMocks.listThreadTurnIdPage.mockResolvedValue({ turnIds: [], complete: false })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('filterGroupsByWorkspaceRoots', () => {
  it('keeps projectless chats visible when workspace roots are configured', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'Projectless',
        threads: [thread('projectless-chat', '')],
      },
      {
        projectName: 'allowed-project',
        threads: [thread('allowed-chat', '/tmp/allowed-project')],
      },
      {
        projectName: 'other-project',
        threads: [thread('other-chat', '/tmp/other-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/allowed-project'],
      labels: {},
      active: ['/tmp/allowed-project'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'Projectless',
      'allowed-project',
    ])
  })

  it('keeps workspace roots with the same folder name as separate projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'api',
        threads: [
          thread('first-api-chat', '/tmp/first/api'),
          thread('second-api-chat', '/tmp/second/api'),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {},
      active: ['/tmp/first/api', '/tmp/second/api'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      '/tmp/first/api',
      '/tmp/second/api',
    ])
  })

  it('uses Codex project-order when workspace roots are hydrated', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('alpha-chat', '/tmp/alpha')],
      },
      {
        projectName: 'beta',
        threads: [thread('beta-chat', '/tmp/beta')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/alpha', '/tmp/beta'],
      labels: {},
      active: ['/tmp/alpha'],
      projectOrder: ['/tmp/beta', '/tmp/alpha'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'beta',
      'alpha',
    ])
  })

  it('keeps empty duplicate workspace roots visible in Codex project order', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'TestChat',
        threads: [thread('testchat-chat', '/Users/example/temp/TestChat')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/example/Documents/New project 2/TestChat', '/Users/example/temp/TestChat'],
      labels: {},
      active: ['/Users/example/Documents/New project 2/TestChat', '/Users/example/temp/TestChat'],
      projectOrder: ['/Users/example/Documents/New project 2/TestChat', '/Users/example/temp/TestChat'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['/Users/example/Documents/New project 2/TestChat', 0],
      ['/Users/example/temp/TestChat', 1],
    ])
  })

  it('keeps remote projects from Codex project order visible as empty project rows', () => {
    const groups: UiProjectGroup[] = []
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['remote-project-id', 0],
      ['local-project', 0],
    ])
  })

  it('keeps managed worktree threads under the matching workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/example/Git-projects/codex-web-local'),
          thread('worktree-chat', '/Users/example/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/example/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/example/Git-projects/codex-web-local'],
      projectOrder: ['/Users/example/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['codex-web-local', ['main-chat', 'worktree-chat']],
    ])
  })

  it('keeps unregistered managed worktrees under the main root when another managed worktree root is registered', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/example/Git-projects/codex-web-local'),
          thread('registered-worktree-chat', '/Users/example/.codex/worktrees/a77f/codex-web-local', { hasWorktree: true }),
          thread('unregistered-worktree-chat', '/Users/example/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: [
        '/Users/example/Git-projects/codex-web-local',
        '/Users/example/.codex/worktrees/a77f/codex-web-local',
      ],
      labels: {
        '/Users/example/.codex/worktrees/a77f/codex-web-local': 'codex-web-local2',
      },
      active: ['/Users/example/Git-projects/codex-web-local'],
      projectOrder: ['/Users/example/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/example/Git-projects/codex-web-local', ['main-chat', 'unregistered-worktree-chat']],
      ['/Users/example/.codex/worktrees/a77f/codex-web-local', ['registered-worktree-chat']],
    ])
  })

  it('does not group unrelated git worktrees under a same-leaf workspace root project', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/example/Git-projects/codex-web-local'),
          thread('other-git-worktree-chat', '/tmp/other/.git/worktrees/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/example/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/example/Git-projects/codex-web-local'],
      projectOrder: ['/Users/example/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/example/Git-projects/codex-web-local', ['main-chat']],
    ])
  })
})

describe('removeThreadFromGroups', () => {
  it('removes an archived thread and drops the now-empty project group', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
      {
        projectName: 'archived-project',
        threads: [thread('archive-me', '/tmp/archived-project')],
      },
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
      {
        projectName: 'empty-workspace-root',
        threads: [],
      },
    ]

    expect(removeThreadFromGroups(groups, 'archive-me').map((group) => [
      group.projectName,
      group.threads.map((row) => row.id),
    ])).toEqual([
      ['alpha', ['keep-alpha']],
      ['beta', ['keep-beta']],
      ['empty-workspace-root', []],
    ])
  })

  it('preserves referential identity when the thread is absent', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
    ]

    expect(removeThreadFromGroups(groups, 'missing-thread')).toBe(groups)
  })
})

describe('workspace roots project persistence helpers', () => {
  it('collects duplicate-path project roots by full path when removing a project', () => {
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {
        '/tmp/first/api': 'First API',
        '/tmp/second/api': 'Second API',
      },
      active: ['/tmp/first/api'],
      projectOrder: ['/tmp/first/api', '/tmp/second/api'],
    }

    expect([...collectWorkspaceRootPathsForProjectRemoval(rootsState, '/tmp/first/api')]).toEqual([
      '/tmp/first/api',
    ])
  })

  it('preserves remote project ids in explicit project order when persisting workspace roots', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'local-project',
        threads: [thread('local-chat', '/tmp/local-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(buildWorkspaceRootsProjectOrderState(rootsState, ['remote-project-id', 'local-project'], groups)).toEqual({
      order: ['/tmp/local-project'],
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
    })
  })
})

describe('thread unread state helpers', () => {
  const cutoffIso = '2026-05-01T12:00:00.000Z'

  it('uses the initialization cutoff when a thread has no read state', () => {
    expect(isThreadUnreadByLastRead('2026-05-01T11:59:59.000Z', undefined, cutoffIso)).toBe(false)
    expect(isThreadUnreadByLastRead('2026-05-01T12:00:01.000Z', undefined, cutoffIso)).toBe(true)
  })

  it('uses per-thread read state instead of the global cutoff after a thread is read', () => {
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:30:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(false)
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:50:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(true)
  })
})

describe('collaboration mode selection', () => {
  it('can prime an empty selected thread without clearing persisted selection', () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
    })

    const state = useDesktopState()

    expect(state.selectedThreadId.value).toBe('thread-a')

    state.primeSelectedThread('', { persist: false })

    expect(state.selectedThreadId.value).toBe('')
    expect(window.localStorage.getItem('codex-web-local.selected-thread-id.v1')).toBe('thread-a')
  })

  it('does not carry plan mode from new chats into existing threads', () => {
    installTestWindow({
      'codex-web-local.collaboration-mode.v1': 'plan',
    })

    const state = useDesktopState()

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')

    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(window.localStorage.getItem('codex-web-local.collaboration-mode-by-context.v1')).toBe(null)

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')
    state.primeSelectedThread('thread-b')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('plan')
  })
})

describe('Codex CLI availability', () => {
  it('surfaces a chat runtime error when the app-server bridge cannot find Codex CLI', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockRejectedValue(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })

    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')
  })

  it('clears a previous Codex CLI missing banner when a later refresh fails for another reason', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockRejectedValueOnce(new Error('Codex CLI is not available. Install @openai/codex or set CODEXUI_CODEX_COMMAND.'))
      .mockRejectedValueOnce(new Error('Connection lost'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODEXUI_CODEX_COMMAND.')

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.error.value).toBe('Connection lost')
    expect(state.codexCliMissingError.value).toBe('')
  })

})

describe('startup request deduplication', () => {
  it('reloads cached thread titles on forced thread refresh', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadTitleCache
      .mockResolvedValueOnce({ titles: {} })
      .mockResolvedValueOnce({ titles: { 'thread-1': 'Imported title' } })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('thread-1')

    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Imported title')
  })

  it('reuses a just-loaded thread list during startup refresh bursts', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      await state.refreshAll({ includeSelectedThreadMessages: false })

      expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([
      {
        name: 'example',
        description: 'Example skill',
        path: '/tmp/project/.agents/skills/example/SKILL.md',
        scope: 'project',
        enabled: true,
      },
    ])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning('gpt-5.5'))

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.getSkillsList).toHaveBeenCalledWith(['/tmp/project'])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('reuses a just-loaded empty skills list for the same selected cwd', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning('gpt-5.5'))

    try {
      const state = useDesktopState()
      state.primeSelectedThread('thread-1')
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

      expect(gatewayMocks.getSkillsList).toHaveBeenCalledTimes(1)
      expect(state.installedSkills.value).toEqual([])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('bypasses recent thread-list reuse for event-driven thread refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1000)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-1', '/tmp/project')] }],
      nextCursor: null,
    })

    try {
      const state = useDesktopState()
      await state.refreshAll({ includeSelectedThreadMessages: false })
      const callsBeforeNotification = gatewayMocks.getThreadGroupsPage.mock.calls.length
      state.startPolling()
      expect(notificationHandler).toBeDefined()
      notificationHandler!({
        method: 'thread/name/updated',
        params: {
          threadId: 'thread-1',
          threadName: 'Updated title',
        },
      })
      await Promise.resolve()
      await Promise.resolve()

      expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBeforeNotification)
    } finally {
      nowSpy.mockRestore()
    }
  })
})

describe('live error overlay', () => {
  it('shows the default thinking overlay while a selected thread is in progress without activity events', async () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'create todo list app',
          messageType: 'userMessage',
        },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-thinking')
    await state.loadMessages('thread-thinking')

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking',
      reasoningText: '',
      errorText: '',
    })
  })

  it('keeps a new live error visible when an older persisted turn error exists', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'old-error',
          role: 'system',
          text: 'old persisted failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-errors')
    await state.loadMessages('thread-with-errors')
    state.startPolling()

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-errors',
        turnId: 'new-turn',
        turn: {
          id: 'new-turn',
          status: 'failed',
          error: { message: 'new live failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value?.errorText).toBe('new live failure')
  })

  it('suppresses a live error only after that same error has persisted', async () => {
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'persisted-error',
          role: 'system',
          text: 'same failure',
          messageType: 'turnError',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-persisted-error')
    await state.loadMessages('thread-with-persisted-error')
    state.startPolling()

    notificationHandler?.({
      method: 'turn/completed',
      params: {
        threadId: 'thread-with-persisted-error',
        turnId: 'same-turn',
        turn: {
          id: 'same-turn',
          status: 'failed',
          error: { message: 'same failure' },
        },
      },
    })

    expect(state.selectedLiveOverlay.value).toBe(null)
  })

  it('restores the live reasoning snapshot for an in-progress thread after refresh (round-27)', async () => {
    // 问题 4/8：刷新后 live-overlay-reasoning 消失——服务端不回放 reasoning
    // 增量，overlay 思考文本是页面内存态。修复后轮次进行中把思考尾部快照
    // 写 localStorage，加载 in-progress 线程时恢复快照文本。
    installTestWindow({
      'codex-web-local.live-reasoning-snapshot.v1': JSON.stringify({
        'thread-snapshot': { text: '正在分析重命名冲突策略…', ts: Date.now() },
      }),
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: '继续',
          messageType: 'userMessage',
        },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-snapshot')
    await state.loadMessages('thread-snapshot')

    expect(state.selectedLiveOverlay.value?.reasoningText).toContain('正在分析重命名冲突策略')
  })

  it('maps commandExecution started to the Running command overlay label', async () => {
    // round-24：Running command 时 live-overlay-details 只含命令文本（命令文本
    // 已显示在消息列表的 WorkBlockItem 里），LiveOverlayItem 据此隐藏 details。
    installTestWindow()
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'run it',
          messageType: 'userMessage',
        },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-running-cmd')
    await state.loadMessages('thread-running-cmd')
    state.startPolling()

    notificationHandler?.({
      method: 'item/started',
      params: {
        threadId: 'thread-running-cmd',
        turnId: 'turn-1',
        itemId: 'cmd-1',
        item: { type: 'commandExecution', id: 'cmd-1', command: 'ls -la', status: 'in_progress' },
      },
    })

    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Running command')
    // details 只有命令文本（组件层面在 Running command 下隐藏展示）
    expect(state.selectedLiveOverlay.value?.activityDetails).toEqual(['ls -la'])
  })
})

describe('empty thread-read snapshot protection (round-132)', () => {
  const THREAD_ID = 'thread-empty-snapshot'

  it('keeps local history when a non-silent refresh gets an empty snapshot (round-132)', async () => {
    // 线上症状 A：「Thinking 的时候整个消息列表都不见了」。非 silent 刷新（前台恢复 /
    // 账号刷新 / selectThread）拿到 0 条响应时 preserveMissing 为假 → 本地历史被整体
    // 替换成空数组；而空快照常同时带 inProgress=true（桥层 materialization-pending
    // 兜底就长这样），于是列表清空、只剩一个 Thinking 浮层。修复后必须保留本地历史，
    // 并留一条可检索的警告。
    installTestWindow()
    let now = 1_000_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [
        { id: 'user-1', role: 'user', text: '改一下', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
        { id: 'agent-1', role: 'assistant', text: '好的', messageType: 'agentMessage', turnId: 'turn-1', turnIndex: 0 },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })

    const state = useDesktopState()
    state.primeSelectedThread(THREAD_ID)
    await state.loadMessages(THREAD_ID)
    expect(state.messages.value.map((message) => message.id)).toEqual(['user-1', 'agent-1'])

    // 前台恢复：非 silent、不带 force——靠「后台驻留超过复用窗口 + 线程 inProgress」
    // 跳过复用，与线上真实触发条件一致（Date.now 前推 5s）。
    now += 5000
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    await state.loadMessages(THREAD_ID)

    expect(state.messages.value.map((message) => message.id)).toEqual(['user-1', 'agent-1'])
    // 空快照同样没有轮次，不能让它整体覆盖本地轮次索引（耗时 / 轮次摘要按 turnId 查表）。
    expect(state.resolveThreadTurnIndex(THREAD_ID, 'turn-1')).toBe(0)
    const keptWarnings = warnSpy.mock.calls.filter((call) =>
      String(call[0] ?? '').includes('keeping local history'),
    )
    expect(keptWarnings).toHaveLength(1)
    expect(String(keptWarnings[0][0])).toContain(THREAD_ID)
    warnSpy.mockRestore()
    nowSpy.mockRestore()
  })

  it('leaves a genuinely empty thread empty, and a non-empty snapshot still replaces history', async () => {
    // 反向保证：真的空线程（本地也没有历史）不受保护影响，也不该产生噪音警告。
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => 1_000_000)
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const state = useDesktopState()
    state.primeSelectedThread('thread-brand-new')
    await state.loadMessages('thread-brand-new')

    expect(state.messages.value).toEqual([])
    expect(
      warnSpy.mock.calls.filter((call) => String(call[0] ?? '').includes('keeping local history')),
    ).toHaveLength(0)
    warnSpy.mockRestore()
    nowSpy.mockRestore()
  })
})

describe('provider model selection', () => {
  it('ignores global selected-model localStorage when OpenCode Zen is the active provider', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'gpt-5.5',
      }),
      'codex-web-local.selected-model-id.v1': 'gpt-5.5',
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'opencode-zen',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning(
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
    })
    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('').trim()).toBe('big-pickle')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::opencode-zen': 'big-pickle',
    })
    expect(window.localStorage.getItem('codex-web-local.selected-model-id.v1')).toBe(null)
  })

  it('restores a valid provider-scoped OpenCode Zen selected model from localStorage', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::opencode-zen': 'ring-2.6-1t-free',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'opencode-zen',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning(
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('ring-2.6-1t-free')
    expect(state.readModelIdForThread('').trim()).toBe('ring-2.6-1t-free')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::opencode-zen': 'ring-2.6-1t-free',
    })
  })

  it('stores the new-thread Codex model in a provider-scoped slot', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::openrouter-free': 'openrouter/free',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning(
      'gpt-5.5',
      'gpt-5.4-mini',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::openrouter-free': 'openrouter/free',
      '__new-thread-provider__::codex': 'gpt-5.5',
    })
  })

  it('drops stale non-Codex selected models from the Codex model list', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread-provider__::codex': 'big-pickle',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning(
      'gpt-5.5',
      'gpt-5.4-mini',
    ))

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'gpt-5.5',
      'gpt-5.4-mini',
    ])
    expect(state.availableModelIds.value).not.toContain('big-pickle')
    expect(state.selectedModelId.value).toBe('gpt-5.5')
    expect(state.readModelIdForThread('').trim()).toBe('gpt-5.5')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1') ?? '{}')).toEqual({
      '__new-thread-provider__::codex': 'gpt-5.5',
    })
  })

  it('uses model-specific reasoning levels and defaults to medium without an explicit selection', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: '',
      reasoningEffort: 'ultra',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue([
      {
        id: 'gpt-5.6-sol',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
        defaultReasoningEffort: 'low',
      },
      {
        id: 'gpt-5.5',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'medium',
      },
      {
        id: 'gpt-5.4-mini',
        supportedReasoningEfforts: ['low', 'medium'],
        defaultReasoningEffort: 'medium',
      },
    ])

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    expect(state.availableModelReasoningEfforts.value['gpt-5.5']).toEqual(['low', 'medium', 'high', 'xhigh'])

    state.setSelectedReasoningEffort('high')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.selectedReasoningEffort.value).toBe('high')

    state.setSelectedModelIdForThread('__new-thread__', 'gpt-5.5')
    expect(state.selectedReasoningEffort.value).toBe('high')

    state.setSelectedModelIdForThread('__new-thread__', 'gpt-5.4-mini')
    expect(state.selectedReasoningEffort.value).toBe('medium')

    state.setSelectedReasoningEffort('ultra')
    expect(state.selectedReasoningEffort.value).toBe('medium')
  })

  it('keeps an existing OpenCode Zen thread locked to Zen models after Codex auth becomes active', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('legacy-zen-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'opencode-zen') {
        return modelsWithoutReasoning('big-pickle', 'ring-2.6-1t-free')
      }
      return modelsWithoutReasoning('gpt-5.5', 'gpt-5.4-mini')
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('legacy-zen-thread')
    await state.loadMessages('legacy-zen-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getAvailableModels).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
    })
    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('legacy-zen-thread')).toBe('big-pickle')
    expect(state.readModelIdForThread('')).toBe('gpt-5.4-mini')
  })

  it('loads provider models for a selected provider-backed thread during scheduled refreshes', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('legacy-zen-thread', '/tmp/project')] }],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockImplementation(async (options?: { providerId?: string }) => {
      if (options?.providerId === 'opencode-zen') {
        return modelsWithoutReasoning('big-pickle', 'ring-2.6-1t-free')
      }
      return modelsWithoutReasoning('gpt-5.5', 'gpt-5.4-mini')
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'opencode_zen',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('legacy-zen-thread')
    await state.loadMessages('legacy-zen-thread')
    await state.refreshAll({ includeSelectedThreadMessages: false })
    await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))

    expect(gatewayMocks.getAvailableModels).toHaveBeenLastCalledWith({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
    })
    expect(state.availableModelIds.value).toEqual(['big-pickle', 'ring-2.6-1t-free'])
    expect(state.selectedModelId.value).toBe('big-pickle')
  })

  it('captures the active provider when creating a new thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.startThread.mockResolvedValue({
      threadId: 'codex-thread',
      model: 'gpt-5.5',
      modelProvider: 'openai',
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.5',
      modelProvider: 'openai',
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread('hi', '/tmp/project')

    expect(gatewayMocks.startThread).toHaveBeenCalledWith('/tmp/project', 'gpt-5.5')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'codex-thread',
      'hi',
      [],
      'gpt-5.5',
      'medium',
      undefined,
      [],
      'default',
    )
    expect(state.readModelIdForThread('codex-thread')).toBe('gpt-5.5')
    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'hi' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)

    const modelConfigCallsBeforeLoad = gatewayMocks.getCurrentModelConfig.mock.calls.length
    const availableModelCallsBeforeLoad = gatewayMocks.getAvailableModels.mock.calls.length
    await state.loadMessages('codex-thread')
    expect(gatewayMocks.getCurrentModelConfig).toHaveBeenCalledTimes(modelConfigCallsBeforeLoad)
    expect(gatewayMocks.getAvailableModels).toHaveBeenCalledTimes(availableModelCallsBeforeLoad)
    expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hi',
      'assistant:Hi.',
    ])
  })

  it('refreshes a loaded optimistic thread when completion events arrive', async () => {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.4-mini',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.startThread.mockResolvedValue({
      threadId: 'mini-thread',
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: 'gpt-5.4-mini',
      modelProvider: 'openai',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'hi',
          messageType: 'userMessage',
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          text: 'Hi.',
          messageType: 'agentMessage',
        },
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.sendMessageToNewThread('hi', '/tmp/project')
    state.startPolling()
    expect(notificationHandler).toBeDefined()
    notificationHandler!({
      method: 'turn/completed',
      params: {
        threadId: 'mini-thread',
        turn: { id: 'turn-1', status: 'completed' },
      },
    })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('mini-thread')
    expect(state.messages.value.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hi',
      'system:Worked for <1s',
      'assistant:Hi.',
    ])
  })

  it('surfaces selected thread load failures and still refreshes models', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.5',
      providerId: '',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getAvailableModels.mockResolvedValue(modelsWithoutReasoning('gpt-5.5', 'gpt-5.4-mini'))
    gatewayMocks.resumeThread.mockRejectedValue(new Error('thread not found'))

    const state = useDesktopState()
    state.primeSelectedThread('missing-thread')
    await state.refreshAll({
      includeSelectedThreadMessages: true,
      awaitAncillaryRefreshes: true,
    })

    expect(state.selectedLiveOverlay.value?.errorText).toContain('thread not found')
    expect(state.availableModelIds.value).toEqual(['gpt-5.5', 'gpt-5.4-mini'])
    expect(state.selectedModelId.value).toBe('gpt-5.5')

    await state.ensureThreadMessagesLoaded('missing-thread', { silent: true })
    await state.loadMessages('missing-thread')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })
})

describe('findAdjacentThreadId', () => {
  it('selects the next thread after the archived thread', () => {
    const threads = [
      thread('first-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
      thread('next-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('next-thread')
  })

  it('falls back to the previous thread when the last thread is archived', () => {
    const threads = [
      thread('previous-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('previous-thread')
  })

  it('returns no fallback when there is no adjacent thread', () => {
    expect(findAdjacentThreadId([thread('selected-thread', '/tmp/project')], 'selected-thread')).toBe('')
  })
})

describe('P1-3 notification surface', () => {
  function captureNotificationHandler(): (notification: { method: string; params?: unknown }) => void {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getSkillsList.mockResolvedValue([])
    return (notification) => notificationHandler!(notification)
  }

  it('forwards app/list/updated to realtime event listeners', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    const received: string[] = []
    const stopListening = state.onRealtimeEvent((method) => received.push(method))

    sendNotification({ method: 'app/list/updated', params: { data: [] } })
    sendNotification({ method: 'mcpServer/startupStatus/updated', params: { name: 'server', status: 'running' } })
    sendNotification({ method: 'mcpServer/oauthLogin/completed', params: { name: 'server', success: true } })

    expect(received).toEqual([
      'app/list/updated',
      'mcpServer/startupStatus/updated',
      'mcpServer/oauthLogin/completed',
    ])
    stopListening()
  })

  it('refreshes skills exactly once with force after a 0.149.1 skills/changed invalidation', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startPolling()
    const callsBefore = gatewayMocks.getSkillsList.mock.calls.length

    sendNotification({ method: 'skills/changed', params: {} })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getSkillsList.mock.calls).toHaveLength(callsBefore + 1)
    expect(gatewayMocks.getSkillsList.mock.calls.at(-1)).toEqual([undefined])
  })

  it('queues one selected-thread refresh for a 0.149.1 thread/status/changed notification', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    gatewayMocks.getThreadDetail.mockResolvedValue({ thread: { id: 'thread-1', turns: [] } })
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.primeSelectedThread('thread-1')
    state.startPolling()
    const callsBefore = gatewayMocks.getThreadGroupsPage.mock.calls.length

    sendNotification({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'active', activeFlags: [] } } })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('does not surface errors or duplicate messages for 0.149.1 auto-review notifications', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    const listCallsBefore = gatewayMocks.getThreadGroupsPage.mock.calls.length

    sendNotification({ method: 'item/autoApprovalReview/started', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'review-1' } })
    sendNotification({ method: 'item/autoApprovalReview/completed', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'review-1' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBe(listCallsBefore)
    expect(state.messages.value).toEqual([])
  })

  it('ignores 0.149.1 model reroutes without creating duplicate messages', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()

    sendNotification({ method: 'model/rerouted', params: { threadId: 'thread-1', turnId: 'turn-1', fromModel: 'a', toModel: 'b', reason: 'fallback' } })
    await Promise.resolve()

    expect(state.messages.value).toEqual([])
  })

  it('refreshes the thread list on thread lifecycle notifications', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    const callsBefore = gatewayMocks.getThreadGroupsPage.mock.calls.length

    sendNotification({ method: 'thread/archived', params: { threadId: 'thread-1' } })
    sendNotification({ method: 'thread/deleted', params: { threadId: 'thread-1' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBefore)
  })

  it('silently ignores known notifications with no UI consumer', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    const listCallsBefore = gatewayMocks.getThreadGroupsPage.mock.calls.length

    sendNotification({ method: 'model/rerouted', params: { threadId: 'thread-1', turnId: 'turn-1', fromModel: 'a', toModel: 'b', reason: 'fallback' } })
    sendNotification({ method: 'turn/moderationMetadata', params: { threadId: 'thread-1', turnId: 'turn-1', metadata: {} } })
    sendNotification({ method: 'item/mcpToolCall/progress', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', message: 'progress' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBe(listCallsBefore)
  })

  it('does not reload the thread list for high-frequency realtime voice blocks', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    const listCallsBefore = gatewayMocks.getThreadGroupsPage.mock.calls.length

    sendNotification({ method: 'thread/realtime/outputAudio/delta', params: { threadId: 'thread-1', itemId: 'item-1', deltaBase64: 'abc' } })
    sendNotification({ method: 'thread/realtime/transcript/delta', params: { threadId: 'thread-1', itemId: 'item-1', delta: 'hi' } })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBe(listCallsBefore)
  })

  it('archives live reasoning into the persisted message list when a turn completes', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-1', delta: '先确认环境' } })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-1', delta: '，再规划步骤' } })
    await Promise.resolve()

    // agent 内容开始 → clearLiveReasoningForThread 把 live thinking 存档
    sendNotification({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '开始回答' } })
    await Promise.resolve()

    const stored = window.localStorage.getItem('codex-web-local.thread-reasoning.v1')
    expect(stored).toBeTruthy()
    expect(stored).toContain('先确认环境，再规划步骤')
    // round-27：按 itemId 的稳定 id（此前为 reasoning:local:*）
    expect(stored).toContain('reasoning:item:thread-1:rs-1')
  })

  it('captures full reasoning items from item/started + item/completed and archives them', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    // This app-server does not stream item/reasoning/textDelta; reasoning
    // content arrives inline in the full item payloads.
    sendNotification({ method: 'turn/started', params: { threadId: 'thread-1', turnId: 'turn-1' } })
    sendNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'rs-1',
        item: { type: 'reasoning', id: 'rs-1', summary: [], content: [{ type: 'reasoning_text', text: '先探索环境' }] },
      },
    })
    await Promise.resolve()
    expect(state.selectedLiveOverlay.value?.reasoningText).toContain('先探索环境')

    // item/completed re-emits the same item with the full text; only the
    // missing suffix should be appended, not a duplicate.
    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'rs-1',
        item: { type: 'reasoning', id: 'rs-1', summary: [], content: [{ type: 'reasoning_text', text: '先探索环境，再规划步骤' }] },
      },
    })
    await Promise.resolve()
    expect(state.selectedLiveOverlay.value?.reasoningText).toBe('先探索环境，再规划步骤')

    sendNotification({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '开始回答' } })
    await Promise.resolve()

    const stored = window.localStorage.getItem('codex-web-local.thread-reasoning.v1')
    expect(stored).toBeTruthy()
    expect(stored).toContain('先探索环境，再规划步骤')
  })

  it('archives textDelta reasoning with per-item anchors when commands interleave', async () => {
    // round-24：textDelta 增量通道不伴随 item/started 的 reasoning 项，
    // 此前 turnItemSequenceByThreadId 没有 reasoning 条目 → buildTurnReasoningItems
    // 为空 → 回退整段存档（无 reasoningAnchorMessageId）→ 刷新后全部思考
    // 按 turnIndex 插到轮首。修复后增量通道也按 item 粒度记录时序与文本。
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({ method: 'turn/started', params: { threadId: 'thread-1', turnId: 'turn-1' } })
    // 思考A（增量）→ 命令 → 思考B（增量）→ agent 内容
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-1', delta: '思考A' } })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-1', delta: ' 追加' } })
    sendNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'cmd-1',
        item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', status: 'in_progress' },
      },
    })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-2', delta: '思考B' } })
    await Promise.resolve()

    // agent 内容开始 → clearLiveReasoningForThread 把 live thinking 存档
    sendNotification({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '开始回答' } })
    await Promise.resolve()

    const stored = window.localStorage.getItem('codex-web-local.thread-reasoning.v1')
    expect(stored).toBeTruthy()
    expect(stored).toContain('思考A 追加')
    expect(stored).toContain('思考B')
    // 思考A 锚定该轮首条（无前置工具时为空锚点回退轮首），思考B 锚定命令 cmd-1
    expect(stored).toContain('reasoningAnchorMessageId":"cmd-1"')
  })

  it('keeps the turn item timeline across mid-turn agent content clears (round-27)', async () => {
    // 问题 12：agent 内容事件中途清理曾删除 turnItemSequenceByThreadId，
    // 该轮后续思考项全部丢失锚点 → 刷新后思考堆到用户消息后、模型回答前。
    // 修复后中途清理保留时间线，思考 B/C 的锚点依然指向各自之前的命令。
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({ method: 'turn/started', params: { threadId: 'thread-1', turnId: 'turn-1' } })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-1', delta: '思考A' } })
    sendNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'cmd-1',
        item: { type: 'commandExecution', id: 'cmd-1', command: 'ls', status: 'in_progress' },
      },
    })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-2', delta: '思考B' } })
    // 第一次 agent 内容事件：中途清理（保留时间线）
    sendNotification({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '回答1' } })
    await Promise.resolve()

    // 清理后再来的命令与思考：时间线未被删除，思考C 应锚定 cmd-2
    sendNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'cmd-2',
        item: { type: 'commandExecution', id: 'cmd-2', command: 'cat', status: 'in_progress' },
      },
    })
    sendNotification({ method: 'item/reasoning/textDelta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'rs-3', delta: '思考C' } })
    sendNotification({ method: 'item/agentMessage/delta', params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-2', delta: '回答2' } })
    await Promise.resolve()

    const stored = window.localStorage.getItem('codex-web-local.thread-reasoning.v1')
    expect(stored).toBeTruthy()
    expect(stored).toContain('思考B')
    expect(stored).toContain('思考C')
    expect(stored).toContain('reasoningAnchorMessageId":"cmd-1"')
    // 关键断言：中途清理后思考C 仍锚定命令 cmd-2（旧代码此处锚点为空）
    expect(stored).toContain('reasoningAnchorMessageId":"cmd-2"')
  })

  it('ignores whitespace-only agentMessage completed items (round-189 provider keep-alive)', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')
    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'agent-blank',
        item: { type: 'agentMessage', id: 'agent-blank', text: ' ' },
      },
    })
    await Promise.resolve()

    expect(state.messages.value.some((message) => message.id === 'agent-blank')).toBe(false)
  })

  it('captures plan items from item/completed as live plan messages', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')
    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'turn-1-plan',
        item: {
          type: 'plan',
          id: 'turn-1-plan',
          text: '# 计划\n## 实施步骤\n1. 搭建目录\n2. 实现主程序\n3. 编写自测',
        },
      },
    })
    await Promise.resolve()

    const plan = state.messages.value.find((message) => message.messageType === 'plan' || message.messageType === 'plan.live')
    expect(plan).toBeTruthy()
    // 编号列表优先：只解析 3 个真实步骤，而不是把每个项目符号都当步骤
    expect(plan?.plan?.steps).toHaveLength(3)
    expect(plan?.plan?.steps[0]?.step).toBe('搭建目录')
    expect(plan?.turnId).toBe('turn-1')
  })

  it('finalizes a completed agentMessage as non-live so the final answer is not folded into the process block (round-40)', async () => {
    // round-40：item/completed 的 agentMessage 不能再保持 agentMessage.live，
    // 否则 isFinalAssistantItem 因类型以 .live 结尾拒绝标记 final-assistant，
    // 最终助手文本会被渲染进程块、缺失 data-role=assistant 块。此处应修正为 agentMessage。
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '回答正文' },
    })
    await Promise.resolve()
    // 流式期间保持 live
    expect(state.messages.value.find((m) => m.id === 'agent-1')?.messageType).toBe('agentMessage.live')

    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'agent-1',
        item: { type: 'agentMessage', id: 'agent-1', text: '回答正文' },
      },
    })
    await Promise.resolve()
    const agent = state.messages.value.find((m) => m.id === 'agent-1')
    expect(agent).toBeTruthy()
    expect(agent?.messageType).toBe('agentMessage')
  })

  it('keeps notification turn metadata on live agent delta and completion messages', async () => {
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({ method: 'turn/started', params: { threadId: 'thread-1', turnId: 'turn-1' } })
    sendNotification({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '流式正文' },
    })
    await Promise.resolve()
    expect(state.messages.value.find((m) => m.id === 'agent-1')).toMatchObject({ turnId: 'turn-1', turnIndex: 0 })

    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { type: 'agentMessage', id: 'agent-1', text: '完成正文' },
      },
    })
    await Promise.resolve()
    expect(state.messages.value.find((m) => m.id === 'agent-1')).toMatchObject({ turnId: 'turn-1', turnIndex: 0 })
  })

  it('deduplicates live agent messages with identical text but different ids (round-52)', async () => {
    // round-52：同一段助手文本可能以两个不同 id 进入 live——delta 通道用
    // params.itemId，completed 通道用 item.id（两者不同）。mergeLiveMessages
    // 只按 id 去重，需在 live 写入源头按规范化文本去重，只保留最新一条。
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    sendNotification({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'agent-1', delta: '回答正文' },
    })
    await Promise.resolve()
    // 流式期间只有一条
    expect(state.messages.value.filter((m) => m.role === 'assistant' && m.text === '回答正文')).toHaveLength(1)

    // completed 用不同 id 携带同一文本（如父/子代理各持不同 item id）
    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'agent-2',
        item: { type: 'agentMessage', id: 'agent-2', text: '回答正文' },
      },
    })
    await Promise.resolve()
    const matches = state.messages.value.filter((m) => m.role === 'assistant' && m.text === '回答正文')
    expect(matches).toHaveLength(1)
    // 保留 completed 的新 id（非 live agentMessage，最终答案不进过程块）
    expect(matches[0].id).toBe('agent-2')
    expect(matches[0].messageType).toBe('agentMessage')
  })

  it('deduplicates cross-source assistant agentMessage with identical text (round-52)', async () => {
    // round-52 最终汇合兜底：同一段助手文本可能以不同 id 同时存在于 persisted
    // （服务端 item.id）与 live（delta params.itemId）。upsertLiveAgentMessage 只
    // 堵 live map 内部，mergeLiveMessages 只按 id 去重 → 跨源同文本不同 id 会在
    // 最终渲染 messages 里出现两条（进行中 process 区重复块）。最终汇合的
    // dedupeAssistantAgentMessageText 应只保留最新一条。
    const sendNotification = captureNotificationHandler()
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: '帮我做件事', messageType: 'userMessage' },
        { id: 'persisted-agent', role: 'assistant', text: '共同的回复文本', messageType: 'agentMessage' },
      ],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')
    await state.loadMessages('thread-1')

    // live 收到同文本不同 id 的 agentMessage（completed 通道 item.id 与 persisted 不同）
    sendNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'live-agent',
        item: { type: 'agentMessage', id: 'live-agent', text: '共同的回复文本' },
      },
    })
    await Promise.resolve()
    const matches = state.messages.value.filter((m) => m.role === 'assistant' && m.text === '共同的回复文本')
    expect(matches).toHaveLength(1)
    // 保留最新一条（live 新写入的 id）
    expect(matches[0].id).toBe('live-agent')
  })

  it('normalizes the archived last plan to plan after a turn completes (round-31)', async () => {
    // 对话完成后（线程空闲）应把本地存档的 plan.live 修正为 plan，
    // 否则输入框上方的计划面板一直显示「更新中」（streaming 跟随 messageType）。
    const sendNotification = captureNotificationHandler()
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false })
    state.startPolling()
    state.primeSelectedThread('thread-1')

    // turn/plan/updated 产生 plan.live 存档
    sendNotification({
      method: 'turn/plan/updated',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        explanation: '计划摘要',
        plan: [
          { step: '步骤一', status: 'completed' },
          { step: '步骤二', status: 'in_progress' },
        ],
      },
    })
    await Promise.resolve()
    expect(state.lastPlanByThreadId.value['thread-1']?.messageType).toBe('plan.live')
    expect(state.lastPlanByThreadId.value['thread-1']?.plan?.isStreaming).toBe(true)

    // 线程进入进行中状态（turn/started），这样 turn/completed 时
    // setThreadInProgress(false) 才会真正触发 clearCompletedTurnLiveState
    sendNotification({
      method: 'turn/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        turn: { id: 'turn-1', status: 'in_progress' },
      },
    })
    await Promise.resolve()

    // turn 完成 → setThreadInProgress(false) → clearCompletedTurnLiveState → 存档修正为 plan
    sendNotification({
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        turn: { id: 'turn-1', status: 'completed' },
      },
    })
    await Promise.resolve()

    const archived = state.lastPlanByThreadId.value['thread-1']
    expect(archived?.messageType).toBe('plan')
    expect(archived?.plan?.isStreaming).toBe(false)
    // localStorage 也应同步
    const stored = window.localStorage.getItem('codex-web-local.thread-last-plan.v1')
    expect(stored).toBeTruthy()
    expect(stored).toContain('"messageType":"plan"')
  })

  it('bypasses recent-load reuse when force is set', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [{ id: 'user-1', role: 'user', text: 'hi', messageType: 'userMessage' }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [{ id: 'user-1', role: 'user', text: 'hi', messageType: 'userMessage' }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-1')
    const messageFetchCalls = () =>
      gatewayMocks.resumeThread.mock.calls.length + gatewayMocks.getThreadDetail.mock.calls.length

    await state.loadMessages('thread-1')
    const callsAfterFirstLoad = messageFetchCalls()
    expect(callsAfterFirstLoad).toBeGreaterThan(0)

    await state.loadMessages('thread-1', { silent: true })
    expect(messageFetchCalls()).toBe(callsAfterFirstLoad)

    await state.loadMessages('thread-1', { silent: true, force: true })
    expect(messageFetchCalls()).toBeGreaterThan(callsAfterFirstLoad)
  })
})

describe('hooks notifications', () => {
  it('loads hooks once and force-refreshes on hook/started and hook/completed', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    gatewayMocks.listHooks.mockResolvedValue([{ cwd: '/repo', hooks: [], warnings: [], errors: [] }])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])

    const state = useDesktopState()
    await state.refreshHooks()
    expect(gatewayMocks.listHooks).toHaveBeenCalledTimes(1)

    state.startPolling()
    expect(notificationHandler).toBeDefined()
    notificationHandler!({ method: 'hook/started' })
    await Promise.resolve()
    await Promise.resolve()
    notificationHandler!({ method: 'hook/completed' })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.listHooks).toHaveBeenCalledTimes(3)
    expect(state.hooksList.value).toEqual([{ cwd: '/repo', hooks: [], warnings: [], errors: [] }])
  })

  it('keeps previous hooks when the refresh fails', async () => {
    installTestWindow()
    gatewayMocks.listHooks
      .mockResolvedValueOnce([{ cwd: '/repo', hooks: [{ event: 'PreToolUse', command: 'pre.sh', timeout: null, enabled: null }], warnings: [], errors: [] }])
      .mockRejectedValueOnce(new Error('boom'))

    const state = useDesktopState()
    await state.refreshHooks()
    await state.refreshHooks({ force: true })

    expect(state.hooksList.value).toEqual([
      { cwd: '/repo', hooks: [{ event: 'PreToolUse', command: 'pre.sh', timeout: null, enabled: null }], warnings: [], errors: [] },
    ])
    expect(state.isHooksLoading.value).toBe(false)
  })
})

describe('rollbackSelectedThread interrupts an in-flight turn first', () => {
  function installRollbackState(threadId: string, options: { inProgress: boolean; activeTurnId: string }) {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'do the thing',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        },
        {
          id: 'agent-1',
          role: 'assistant',
          text: options.inProgress ? 'working...' : 'done',
          messageType: 'agentMessage',
          turnId: 'turn-2',
          turnIndex: 1,
        },
      ],
      inProgress: options.inProgress,
      activeTurnId: options.activeTurnId,
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1 },
      hasMoreOlder: false,
    })
    gatewayMocks.interruptThreadTurn.mockResolvedValue(null)
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.revertThread.mockResolvedValue([
      {
        id: 'user-1',
        role: 'user',
        text: 'do the thing',
        messageType: 'userMessage',
        turnId: 'turn-1',
        turnIndex: 0,
      },
    ])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('stops the active turn before rolling back when the thread is in progress', async () => {
    const state = installRollbackState('thread-rollback', { inProgress: true, activeTurnId: 'turn-2' })
    await state.loadMessages('thread-rollback')

    await state.rollbackSelectedThread('turn-1')

    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-rollback', 'turn-2')
    // round-106：thread/rollback 已移除，回退统一走 thread/revert（beforeTurnId=目标轮）。
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback', 'turn-1')
  })

  it('skips the interrupt and rolls back directly when the thread is idle', async () => {
    const state = installRollbackState('thread-rollback-idle', { inProgress: false, activeTurnId: '' })
    await state.loadMessages('thread-rollback-idle')

    await state.rollbackSelectedThread('turn-1')

    expect(gatewayMocks.interruptThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-idle', 'turn-1')
  })

  it('removes the last turn when rolling back the final user message instead of no-oping', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'only message',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-last')
    await state.loadMessages('thread-rollback-last')

    await state.rollbackSelectedThread('turn-1')

    // 目标轮即最后一轮：此前 numTurns=0 静默 return，现在应移除该轮本身。
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-last', 'turn-1')
  })

  it('removes the target turn and everything after it when rolling back a middle turn', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
        { id: 'agent-1', role: 'assistant', text: 'reply-1', messageType: 'agentMessage', turnId: 'turn-1', turnIndex: 0 },
        { id: 'user-2', role: 'user', text: 'second', messageType: 'userMessage', turnId: 'turn-2', turnIndex: 1 },
        { id: 'agent-2', role: 'assistant', text: 'reply-2', messageType: 'agentMessage', turnId: 'turn-2', turnIndex: 1 },
        { id: 'user-3', role: 'user', text: 'third', messageType: 'userMessage', turnId: 'turn-3', turnIndex: 2 },
        { id: 'agent-3', role: 'assistant', text: 'reply-3', messageType: 'agentMessage', turnId: 'turn-3', turnIndex: 2 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1, 'turn-3': 2 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-middle')
    await state.loadMessages('thread-rollback-middle')

    await state.rollbackSelectedThread('turn-2')

    // 回退中间轮：目标轮（turn-2）及其后的 turn-3 都应被移除。
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-middle', 'turn-2')
  })

  it('clamps to the newest turn instead of silently no-oping when the target turnIndex is unresolved', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
        // turn-2 存在但缺 turnIndex（如通知增量通道写入），且映射表也未登记 → 旧代码 turnIndex<0 静默 return。
        { id: 'user-2', role: 'user', text: 'second', messageType: 'userMessage', turnId: 'turn-2' },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-unresolved')
    await state.loadMessages('thread-rollback-unresolved')

    await state.rollbackSelectedThread('turn-2')

    // 目标轮无法解析时应钳制到最新轮回退，而不是静默放弃导致
    // 「点了回退没反应、最后一条消息还在」。该线程 turn-2 消息自带 turnId，
    // revert 据此直达撤销点。
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-unresolved', 'turn-2')
  })

  it('uses thread/revert directly for paginated history without an exploratory 502 (round-74)', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    // paginated 线程由 historyMode='paginated' 标识；回退据此一次直达 thread/revert，
    // 不应再先打一次注定失败的 thread/rollback（否则 nginx 每次成对 502 60 + 200）。
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'Project', threads: [thread('thread-rollback-paginated', '/tmp/project', { historyMode: 'paginated' })] }],
      nextCursor: null,
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
        { id: 'user-2', role: 'user', text: 'second', messageType: 'userMessage', turnId: 'turn-2', turnIndex: 1 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1 },
      hasMoreOlder: false,
    })
    const revertedMessages = [{ id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 }]
    gatewayMocks.revertThread.mockResolvedValue(revertedMessages)
    // real thread 带 cwd，回滚后走文件回退分支；需让文件回退返回无错误，否则 setPersisted 不执行。
    gatewayMocks.revertThreadFileChanges.mockResolvedValue({ errors: [] })
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-paginated')
    // 让线程列表填充 projectGroups，使 selectedThread 能解析到 historyMode='paginated'。
    await state.refreshAll({ includeSelectedThreadMessages: false })
    await state.loadMessages('thread-rollback-paginated')

    await state.rollbackSelectedThread('turn-2')

    // round-106：回退统一走 thread/revert；thread/rollback 已随上游移除，不存在探路请求。
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-paginated', 'turn-2')
    expect(gatewayMocks.revertThread).toHaveBeenCalledTimes(1)
    expect(state.messages.value.map((m) => m.id)).toEqual(['user-1'])
  })

  it('surfaces revert failures to the user instead of failing silently', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockRejectedValue(new Error('some other failure'))
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-unrelated')
    await state.loadMessages('thread-rollback-unrelated')

    await state.rollbackSelectedThread('turn-1')

    expect(gatewayMocks.revertThread).toHaveBeenCalledTimes(1)
    expect(state.error.value.length).toBeGreaterThan(0)
  })

  it('reconciles locally instead of sending a doomed revert when the target turn is already gone on the server', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
        { id: 'user-2', role: 'user', text: 'second', messageType: 'userMessage', turnId: 'turn-2', turnIndex: 1 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread('thread-rollback-stale')
    await state.loadMessages('thread-rollback-stale')

    // 服务端此刻只剩 turn-1（turn-2 已被上一次回退删掉），而本地缓存里还留着它。
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'first', messageType: 'userMessage', turnId: 'turn-1', turnIndex: 0 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.listThreadTurnIdPage.mockResolvedValue({ turnIds: ['turn-1'], complete: true })

    await state.rollbackSelectedThread('turn-2')

    // 只在确证服务端没有该轮时才不发请求，改为本地对齐：残留消息消失。
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(state.messages.value.map((message) => message.id)).toEqual(['user-1'])
  })

  it('still sends thread/revert when the server turn page cannot settle the question', async () => {
    const state = installRollbackState('thread-rollback-paged', { inProgress: false, activeTurnId: '' })
    await state.loadMessages('thread-rollback-paged')
    // complete: false = 后面还有更老的页 ⇒ 不能判定 turn-2 不存在，必须照旧回退。
    gatewayMocks.listThreadTurnIdPage.mockResolvedValue({ turnIds: ['turn-3'], complete: false })

    await state.rollbackSelectedThread('turn-2')

    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-paged', 'turn-2')
  })

  it('still sends thread/revert when the server presence probe itself fails', async () => {
    const state = installRollbackState('thread-rollback-probe-fail', { inProgress: false, activeTurnId: '' })
    await state.loadMessages('thread-rollback-probe-fail')
    gatewayMocks.listThreadTurnIdPage.mockRejectedValue(new Error('thread/turns/list is not supported by this app-server'))

    await state.rollbackSelectedThread('turn-2')

    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-rollback-probe-fail', 'turn-2')
  })
})

describe('sendMessageToSelectedThread shows the user message immediately', () => {
  function installSendState(threadId: string) {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadReasoningArchive.mockResolvedValue({})
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'hi',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'hi',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-2')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('appends an optimistic user message before the server turn starts', async () => {
    const state = installSendState('thread-send')
    await state.loadMessages('thread-send')

    await state.sendMessageToSelectedThread('hello')

    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'hello' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)
  })
})

describe('sendMessageToSelectedThread steer mode uses explicit turn/steer', () => {
  function installSteerState(threadId: string) {
    installTestWindow()
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadReasoningArchive.mockResolvedValue({})
    // 服务器真相：首次发送后线程处于进行中且活跃轮为 turn-first。
    // loadMessages 会用 detail.inProgress / detail.activeTurnId 覆盖内存状态，
    // mock 必须与之一致，否则发送完成后的 sync 会清掉进行中状态。
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-first',
      turnIndexByTurnId: { 'turn-first': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: '',
      modelProvider: '',
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-first',
      turnIndexByTurnId: { 'turn-first': 0 },
      hasMoreOlder: false,
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-first')
    gatewayMocks.steerThreadTurn.mockResolvedValue('turn-first')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return { state }
  }

  it('steers via turn/steer with the active turn id instead of turn/start', async () => {
    const { state } = installSteerState('thread-steer')
    // 第一次发送走空闲路径建立进行中状态（与真实前端一致），随后同线程的
    // 第二次发送应命中 steer 分支。
    await state.sendMessageToSelectedThread('first message')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)

    await state.sendMessageToSelectedThread('steer me')

    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledWith('thread-steer', 'turn-first', 'steer me', [], [], [])
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'steer me' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)
  })

  it('falls back to queueing when the active turn is not steerable', async () => {
    const { state } = installSteerState('thread-steer-blocked')
    await state.sendMessageToSelectedThread('first message')
    gatewayMocks.steerThreadTurn.mockRejectedValue(new Error('RPC turn/steer failed with HTTP 502: cannot steer a compact turn'))

    await state.sendMessageToSelectedThread('排到后面')

    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    // 排队走 setThreadQueueState 持久化，且不追加乐观消息（排队 UI 自渲染行）。
    expect(gatewayMocks.setThreadQueueState).toHaveBeenCalled()
    const queuedPayload = gatewayMocks.setThreadQueueState.mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect(JSON.stringify(queuedPayload)).toContain('排到后面')
    expect(state.messages.value.some((message) => message.text === '排到后面' && message.messageType === 'userMessage.optimistic')).toBe(false)
  })

  it('falls back to turn/start when the expected turn id no longer matches', async () => {
    const { state } = installSteerState('thread-steer-race')
    await state.sendMessageToSelectedThread('first message')
    gatewayMocks.steerThreadTurn.mockRejectedValue(new Error('RPC turn/steer failed with HTTP 502: expected active turn id `turn-first` but found `turn-999`'))

    await state.sendMessageToSelectedThread('hello after race')

    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.some((message) => (
      message.role === 'user' &&
      message.text === 'hello after race' &&
      message.messageType === 'userMessage.optimistic'
    ))).toBe(true)
  })
})

describe('resolveThreadTurnIndex resolves a plan turn index after refresh', () => {
  function installPlanTurnState(threadId: string) {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        { id: 'user-1', role: 'user', text: 'make a plan', messageType: 'userMessage', turnId: 'turn-plan', turnIndex: 0 },
        { id: 'cmd-1', role: 'system', text: 'npm test', messageType: 'commandExecution', turnId: 'turn-impl', turnIndex: 1 },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-plan': 0, 'turn-impl': 1 },
      hasMoreOlder: false,
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('returns the turn index for known turn ids after loadMessages', async () => {
    const state = installPlanTurnState('thread-plan')
    await state.loadMessages('thread-plan')

    expect(state.resolveThreadTurnIndex('thread-plan', 'turn-plan')).toBe(0)
    expect(state.resolveThreadTurnIndex('thread-plan', 'turn-impl')).toBe(1)
  })

  it('returns undefined for unknown turn ids or unloaded threads', async () => {
    const state = installPlanTurnState('thread-plan')
    await state.loadMessages('thread-plan')

    expect(state.resolveThreadTurnIndex('thread-plan', 'no-such-turn')).toBeUndefined()
    expect(state.resolveThreadTurnIndex('thread-other', 'turn-plan')).toBeUndefined()
  })
})

describe('interruptSelectedThreadTurn removes the unsubmitted turn locally', () => {
  function installInterruptState(threadId: string) {
    // 预置一条属于 turn-1 的 thinking 存档：中断后应随该 turn 一并移除
    installTestWindow({
      'codex-web-local.thread-reasoning.v1': JSON.stringify({
        [threadId]: [
          {
            id: 'reasoning:local:interrupt:1',
            role: 'system',
            text: 'thinking for the interrupted turn',
            messageType: 'reasoning',
            reasoning: { summary: [], content: ['thinking for the interrupted turn'] },
            turnId: 'turn-1',
            turnIndex: 0,
          },
        ],
      }),
    })
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.interruptThreadTurn.mockResolvedValue(null)
    gatewayMocks.resumeThread.mockResolvedValue(null)
    // 第一次 thread/read：turn-1 仅含用户消息（无 agent 输出）→ 中断判定成立；
    // 第二次（中断后强制刷新）：服务端已把 turn-1 整体移除
    gatewayMocks.getThreadDetail
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'user-1',
            role: 'user',
            text: 'do the thing',
            messageType: 'userMessage',
            turnId: 'turn-1',
            turnIndex: 0,
          },
        ],
        inProgress: true,
        activeTurnId: 'turn-1',
        turnIndexByTurnId: { 'turn-1': 0 },
        hasMoreOlder: false,
      })
      .mockResolvedValueOnce({
        messages: [],
        inProgress: false,
        activeTurnId: '',
        turnIndexByTurnId: {},
        hasMoreOlder: false,
      })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('drops the interrupted turn messages and thinking archive, and fills the composer payload', async () => {
    const state = installInterruptState('thread-interrupt')
    await state.loadMessages('thread-interrupt')
    expect(state.messages.value.some((message) => message.id === 'user-1')).toBe(true)

    await state.interruptSelectedThreadTurn()

    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith('thread-interrupt', 'turn-1')
    // 需求 1：中断后消息列表不再残留被中断的用户消息
    expect(state.messages.value.some((message) => message.id === 'user-1')).toBe(false)
    // 被移除 turn 的思考存档一并清理
    expect(state.messages.value.some((message) => message.messageType === 'reasoning' && message.turnId === 'turn-1')).toBe(false)
    // 回填输入框的载荷保留原消息文本
    expect(state.interruptedUnsubmittedMessage.value?.text).toBe('do the thing')
  })

  it('keeps persisted turns untouched when interrupting a turn that produced agent output', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.interruptThreadTurn.mockResolvedValue(null)
    gatewayMocks.resumeThread.mockResolvedValue(null)
    // turn-1 已有 agent 输出（命令执行）：中断不会移除该 turn
    gatewayMocks.getThreadDetail
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'user-1',
            role: 'user',
            text: 'do the thing',
            messageType: 'userMessage',
            turnId: 'turn-1',
            turnIndex: 0,
          },
          {
            id: 'cmd-1',
            role: 'system',
            text: '',
            messageType: 'commandExecution',
            turnId: 'turn-1',
            turnIndex: 0,
            commandExecution: { command: 'ls', status: 'completed', exitCode: 0, aggregatedOutput: '' },
          },
        ],
        inProgress: true,
        activeTurnId: 'turn-1',
        turnIndexByTurnId: { 'turn-1': 0 },
        hasMoreOlder: false,
      })
      .mockResolvedValueOnce({
        messages: [
          {
            id: 'user-1',
            role: 'user',
            text: 'do the thing',
            messageType: 'userMessage',
            turnId: 'turn-1',
            turnIndex: 0,
          },
        ],
        inProgress: false,
        activeTurnId: '',
        turnIndexByTurnId: { 'turn-1': 0 },
        hasMoreOlder: false,
      })
    const state = useDesktopState()
    state.primeSelectedThread('thread-interrupt-agent')
    await state.loadMessages('thread-interrupt-agent')

    await state.interruptSelectedThreadTurn()

    // 有 agent 输出时不判定为「未提交 turn」：不回填、不移除消息
    expect(state.interruptedUnsubmittedMessage.value).toBeNull()
    expect(state.messages.value.some((message) => message.id === 'user-1')).toBe(true)
  })
})

describe('client-side auto-compact pre-send stash & flush', () => {
  const STASH_KEY = 'codex-web-local.stashed-messages.v1'

  function installAutoCompactState() {
    let notificationHandler: (notification: { method: string; params?: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadReasoningArchive.mockResolvedValue({})
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'user-1', role: 'user', text: 'hi', messageType: 'userMessage' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.resumeThread.mockResolvedValue({ model: '', modelProvider: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.compactThread.mockResolvedValue(undefined)
    const state = useDesktopState()
    state.primeSelectedThread('thread-auto-compact')
    state.startPolling()

    function notifyTokenUsage(remainingPercent: number): void {
      const modelContextWindow = 1000
      const usedTokens = Math.round(modelContextWindow * (1 - remainingPercent / 100))
      notificationHandler({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-auto-compact',
          tokenUsage: {
            total: { totalTokens: usedTokens, inputTokens: usedTokens, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
            last: { totalTokens: usedTokens, inputTokens: usedTokens, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
            modelContextWindow,
          },
        },
      })
    }

    function sendNotification(notification: { method: string; params?: unknown }): void {
      notificationHandler(notification)
    }

    return { state, notifyTokenUsage, sendNotification }
  }

  it('stashes the message and starts compaction when remaining context is at the threshold', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    notifyTokenUsage(10)
    await state.sendMessageToSelectedThread('please summarize')

    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)
    expect(state.selectedThreadQueuedMessages.value[0]).toMatchObject({
      text: 'please summarize',
      awaitingCompaction: true,
    })
    expect(gatewayMocks.compactThread).toHaveBeenCalledWith('thread-auto-compact')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    const persisted = window.localStorage.getItem(STASH_KEY) ?? ''
    expect(persisted).toContain('please summarize')
  })

  it('skips the pre-send check when auto-compact is disabled (threshold 0)', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    state.setAutoCompactThreshold(0)
    notifyTokenUsage(10)
    await state.sendMessageToSelectedThread('hello')

    expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
  })

  it('sends immediately when remaining context is above the threshold', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    notifyTokenUsage(50)
    await state.sendMessageToSelectedThread('hello')

    expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
  })

  it('ignores the stale remaining-context percentage once a model switch invalidates the window', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    // 失效窗口前剩余 5%（低于阈值），残值若被留下就会按「旧模型窗口」误判为需要压缩。
    notifyTokenUsage(5)
    state.invalidateThreadContextWindow('thread-auto-compact')

    await state.sendMessageToSelectedThread('hello')

    expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
  })

  it('invalidates the stale context window when the model falls back after an unsupported-model error', async () => {
    installTestWindow()
    const { state, notifyTokenUsage, sendNotification } = installAutoCompactState()
    state.setSelectedModelIdForThread('thread-auto-compact', 'unsupported-model')
    // 线程详情必须报「进行中」：发送后的消息同步看到 inProgress=false 会收口并清掉
    // 暂存请求（clearCompletedTurnLiveState → clearPendingTurnRequest），回退就没得补发。
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'user-1', role: 'user', text: 'hi', messageType: 'userMessage' }],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: { 'turn-1': 0 },
      hasMoreOlder: false,
    })

    await state.sendMessageToSelectedThread('first try')
    notifyTokenUsage(5)
    expect(state.selectedThreadTokenUsage.value?.remainingContextPercent).toBe(5)

    sendNotification({
      method: 'error',
      params: { threadId: 'thread-auto-compact', message: 'Model is not supported' },
    })

    // round-87：回退换模型与手动切换同一语义——旧模型的窗口必须一起失效。
    // 漏了这一步，回退到窗口更小的模型后预检仍按旧（更大）窗口的残值判「还有余量」。
    await vi.waitFor(() => {
      expect(state.readModelIdForThread('thread-auto-compact')).toBe('gpt-5.4-mini')
    })
    expect(state.selectedThreadTokenUsage.value?.modelContextWindow).toBeNull()
    expect(state.selectedThreadTokenUsage.value?.remainingContextPercent).toBeNull()
  })

  it('invalidates the stale context window when a failed turn/start falls back to another model', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    state.setSelectedModelIdForThread('thread-auto-compact', 'unsupported-model')
    // 旧模型窗口：剩余 50%，高于阈值 → 不触发发送前暂存，直接走发送。
    notifyTokenUsage(50)
    expect(state.selectedThreadTokenUsage.value?.remainingContextPercent).toBe(50)
    gatewayMocks.startThreadTurn
      .mockRejectedValueOnce(new Error('Model is not supported'))
      .mockResolvedValue('turn-2')

    await state.sendMessageToSelectedThread('first try')

    // turn/start 同步失败触发的回退（startTurnForThread 内联分支）是这条路径的真实
    // 入口：换到回退模型的同时，旧模型的窗口必须失效，否则预检按旧窗口残值误判。
    expect(state.readModelIdForThread('thread-auto-compact')).toBe('gpt-5.4-mini')
    expect(state.selectedThreadTokenUsage.value?.remainingContextPercent).toBeNull()
    expect(state.selectedThreadTokenUsage.value?.modelContextWindow).toBeNull()
  })

  it('flushes the stashed message after compaction completes', async () => {
    installTestWindow()
    const { state, notifyTokenUsage } = installAutoCompactState()
    notifyTokenUsage(10)
    // 压缩轮询立即看到持久化的 compaction.done → 收口 → flush 补发
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'compaction-1', role: 'system', text: '', messageType: 'compaction.done' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    await state.sendMessageToSelectedThread('please summarize')

    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)

    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    })
    await vi.waitFor(() => {
      expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    })
  })

  it(
    'compacts when a turn ends with the context still at the threshold (round-83)',
    async () => {
      installTestWindow()
      const { notifyTokenUsage, sendNotification } = installAutoCompactState()
      notifyTokenUsage(10)

      // turn 进行中不预检（上下文已定型）——长时间 Thinking 期间不会触发压缩。
      sendNotification({
        method: 'turn/started',
        params: {
          threadId: 'thread-auto-compact',
          turnId: 'turn-1',
          turn: { id: 'turn-1', status: 'in_progress' },
        },
      })
      await Promise.resolve()
      expect(gatewayMocks.compactThread).not.toHaveBeenCalled()

      // turn 结束（线程转空闲）→ 用量仍在阈值内 → 立即压缩，不再等用户下一次发送。
      sendNotification({
        method: 'turn/completed',
        params: {
          threadId: 'thread-auto-compact',
          turnId: 'turn-1',
          turn: { id: 'turn-1', status: 'completed' },
        },
      })
      await vi.waitFor(() => {
        expect(gatewayMocks.compactThread).toHaveBeenCalledWith('thread-auto-compact')
      })
    },
  )

  it(
    'does not compact at the turn boundary while the context is above the threshold',
    async () => {
      installTestWindow()
      const { notifyTokenUsage, sendNotification } = installAutoCompactState()
      notifyTokenUsage(50)

      sendNotification({
        method: 'turn/started',
        params: {
          threadId: 'thread-auto-compact',
          turnId: 'turn-1',
          turn: { id: 'turn-1', status: 'in_progress' },
        },
      })
      await Promise.resolve()
      sendNotification({
        method: 'turn/completed',
        params: {
          threadId: 'thread-auto-compact',
          turnId: 'turn-1',
          turn: { id: 'turn-1', status: 'completed' },
        },
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
    },
  )

  it('resumes stashed messages after a refresh once usage syncs in above the threshold', async () => {
    installTestWindow({
      [STASH_KEY]: JSON.stringify({
        'thread-auto-compact': [
          { id: 'stash-1', text: 'pending message', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' },
        ],
      }),
    })
    const { state, notifyTokenUsage } = installAutoCompactState()
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)
    expect(state.selectedThreadQueuedMessages.value[0]?.awaitingCompaction).toBe(true)

    notifyTokenUsage(60)

    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
        'thread-auto-compact',
        'pending message',
        [],
        undefined,
        'medium',
        undefined,
        [],
        'default',
      )
    })
    await vi.waitFor(() => {
      expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    })
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
  })

  it('re-compacts on refresh when usage is still at the threshold', async () => {
    installTestWindow({
      [STASH_KEY]: JSON.stringify({
        'thread-auto-compact': [
          { id: 'stash-1', text: 'pending message', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' },
        ],
      }),
    })
    const { state, notifyTokenUsage } = installAutoCompactState()
    notifyTokenUsage(10)

    await vi.waitFor(() => {
      expect(gatewayMocks.compactThread).toHaveBeenCalledWith('thread-auto-compact')
    })
  })

  it('removes a stashed message via removeQueuedMessage', async () => {
    installTestWindow({
      [STASH_KEY]: JSON.stringify({
        'thread-auto-compact': [
          { id: 'stash-1', text: 'first', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' },
          { id: 'stash-2', text: 'second', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' },
        ],
      }),
    })
    const { state } = installAutoCompactState()
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(2)

    state.removeQueuedMessage('stash-1')

    expect(state.selectedThreadQueuedMessages.value.map((m) => m.id)).toEqual(['stash-2'])
    const persisted = JSON.parse(window.localStorage.getItem(STASH_KEY) ?? '{}') as Record<string, Array<{ id: string }>>
    expect(persisted['thread-auto-compact']).toHaveLength(1)
  })

  it('sends a stashed message immediately when steered', async () => {
    installTestWindow({
      [STASH_KEY]: JSON.stringify({
        'thread-auto-compact': [
          { id: 'stash-1', text: 'steer me', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' },
        ],
      }),
    })
    const { state } = installAutoCompactState()

    state.steerQueuedMessage('stash-1')

    await vi.waitFor(() => {
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
        'thread-auto-compact',
        'steer me',
        [],
        undefined,
        'medium',
        undefined,
        [],
        'default',
      )
    })
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(0)
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
  })
})

describe('message stream merge helpers', () => {
  function persistedMessage(id: string, role: 'user' | 'assistant' | 'system', turnIndex: number | undefined, extra: Record<string, unknown> = {}) {
    return { id, role, text: id, turnIndex, ...extra } as Parameters<typeof mergePersistedReasoning>[0][number]
  }

  it('drops local reasoning archive entries duplicated by a same-turn server reasoning item (round-188)', () => {
    // 自带 summary 的 provider（litellm/deepseek）会让本地流式存档与服务端
    // reasoning item 同轮各渲染一块：本地存档是原始增量文本（可能因双通道
    // 重复拼接），服务端是干净 summary，两者互含。保留服务端副本、丢弃本地
    // 条目；<20 字符不比，不跨轮。
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('rs-server', 'assistant', 0, {
        messageType: 'reasoning',
        turnId: 'turn-1',
        text: '先探索当前项目数据库，确认主线与阻塞，再规划下一步。',
      }),
      persistedMessage('a1', 'assistant', 0),
    ]
    const localArchive = [
      persistedMessage('r-local', 'system', 0, {
        messageType: 'reasoning',
        turnId: 'turn-1',
        text: '先探索当前项目数据库，确认主线与阻塞，再规划下一步。先探索当前项目数据库，确认主线与阻塞，再规划下一步。',
      }),
      persistedMessage('r-short', 'system', 0, {
        messageType: 'reasoning',
        turnId: 'turn-1',
        text: '短思考',
      }),
      persistedMessage('r-other-turn', 'system', 0, {
        messageType: 'reasoning',
        turnId: 'turn-2',
        text: '先探索当前项目数据库，确认主线与阻塞，再规划下一步。',
      }),
    ]
    const merged = mergePersistedReasoning(persisted, localArchive)
    // 互含的本地条目被丢弃；短文本与跨轮条目保留。
    expect(merged.map((message) => message.id)).toEqual(['u1', 'r-short', 'r-other-turn', 'rs-server', 'a1'])
  })

  it('inserts persisted reasoning after the user message of its turn', () => {
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('a1', 'assistant', 0),
      persistedMessage('u2', 'user', 1),
      persistedMessage('a2', 'assistant', 1),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning' }),
      persistedMessage('r2', 'system', 1, { messageType: 'reasoning' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'r1', 'a1', 'u2', 'r2', 'a2'])
  })

  it('keeps multiple reasoning messages of one turn in archive order', () => {
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning' }),
      persistedMessage('r2', 'system', 0, { messageType: 'reasoning' }),
      persistedMessage('r3', 'system', 0, { messageType: 'reasoning' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'r1', 'r2', 'r3', 'a1'])
  })

  it('interleaves anchored reasoning after its preceding tool/command message', () => {
    // round-23：思考项带时序锚点（reasoningAnchorMessageId）时插到对应
    // 工具/命令之后，实现「提问 -> 思考 -> 工具 -> 思考 -> 回复」的真实时序。
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('cmd1', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('cmd2', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'u1' }),
      persistedMessage('r2', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'cmd1' }),
      persistedMessage('r3', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'cmd2' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'r1', 'cmd1', 'r2', 'cmd2', 'r3', 'a1'])
  })

  it('distributes anchorless reasoning across work items of a turn (round-27)', () => {
    // 问题 12：旧存档无锚点思考曾全部堆在用户消息之后（「用户消息后、模型回答前」
    // 一堵思考墙）。修复后，含工作项的轮按存档顺序把无锚点思考分摊到各命令之后。
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('cmd1', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('cmd2', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning' }),
      persistedMessage('r2', 'system', 0, { messageType: 'reasoning' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'cmd1', 'r1', 'cmd2', 'r2', 'a1'])
  })

  it('matches reasoning anchors against session-cmd-prefixed persisted command ids', () => {
    // round-26：live 阶段 item/started 的 commandExecution id 是 `call_*`，持久化
    // 后 app-server 加 `session-cmd-` 前缀；存档的锚点是 live id，若不兼容前缀
    // 会找不到锚点 → 回退轮首 → 刷新后全部思考堆到每轮开头。
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('session-cmd-call_abc', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'call_abc' }),
      persistedMessage('r2', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'session-cmd-call_abc' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'session-cmd-call_abc', 'r1', 'r2', 'a1'])
  })

  it('distributes stale anchored reasoning (bridge-rewritten ids) across work items (round-29)', () => {
    // live 存档的思考锚点是通知 item id（fc_*/msg_*），app-server 从会话 jsonl
    // 恢复线程历史时把消息 id 改写为 session-cmd-call_*/item-N，刷新后锚点全部
    // 失效。此前这类思考（锚点非空但匹配失败）会堆在用户消息之后（「模型回答
    // 开头」一堵思考墙）；修复后与无锚点思考一样按存档顺序分摊到工作项之间。
    const persisted = [
      persistedMessage('item-1', 'user', 0),
      persistedMessage('session-cmd-call_01_abc', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('item-2', 'assistant', 0),
      persistedMessage('session-cmd-call_02_def', 'system', 0, { messageType: 'commandExecution' }),
      persistedMessage('item-3', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'msg_019fe769-ba53-7133' }),
      persistedMessage('r2', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'fc_019fe769-ba4d-7da3' }),
      persistedMessage('r3', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'msg_019fe769-ea80-7200' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual([
      'item-1',
      'session-cmd-call_01_abc', 'r1',
      'item-2', 'r2',
      'session-cmd-call_02_def', 'r3',
      'item-3',
    ])
  })

  it('falls back to turn placement when the anchor message is missing', () => {
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('r1', 'system', 0, { messageType: 'reasoning', reasoningAnchorMessageId: 'gone-tool' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'r1', 'a1'])
  })

  it('appends reasoning without a turn index, drops orphaned-turn reasoning (round-39)', () => {
    // round-39：轮次已被回滚/删除的思考（turnIndex 在消息流中不存在）不再
    // 追加到末尾——否则会显示成「思考过程堆在对话最后」。仅完全无轮次信息
    // 的旧存档仍兜底追加。
    const persisted = [
      persistedMessage('u1', 'user', 0),
      persistedMessage('a1', 'assistant', 0),
    ]
    const reasoning = [
      persistedMessage('rNoTurn', 'system', undefined, { messageType: 'reasoning' }),
      persistedMessage('rOtherTurn', 'system', 5, { messageType: 'reasoning' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u1', 'a1', 'rNoTurn'])
  })

  it('does not append orphaned reasoning whose turn id is gone from the stream (round-142)', () => {
    // round-142：无 turnIndex 的存档此前一律兜底追加到末尾；但带 turnId 而该轮已不在
    // 消息流里（回退后残留的思考存档）不应再追加，否则刷新后「被回退轮次的思考」会
    // 重新出现在对话最后。完全没有 turnId 的旧存档仍保持兜底追加（见上一例）。
    const persisted = [
      persistedMessage('u2', 'user', 1, { turnId: 'turn-2' }),
      persistedMessage('a2', 'assistant', 1, { turnId: 'turn-2' }),
    ]
    const reasoning = [
      persistedMessage('rGone', 'system', undefined, { messageType: 'reasoning', turnId: 'turn-1' }),
      persistedMessage('rLive', 'system', undefined, { messageType: 'reasoning', turnId: 'turn-2' }),
    ]
    const merged = mergePersistedReasoning(persisted, reasoning)
    expect(merged.map((message) => message.id)).toEqual(['u2', 'a2', 'rLive'])
  })

  it('replaces orphaned reasoning when its turn becomes available again (round-39)', () => {
    // 分页加载补齐旧轮后，原本被丢弃的思考（turnIndex 原先不存在）应能按
    // 正常位置插入，而不是永久消失。
    const reasoning = [
      persistedMessage('rOld', 'system', 1, { messageType: 'reasoning' }),
    ]
    const before = mergePersistedReasoning(
      [persistedMessage('u1', 'user', 0), persistedMessage('a1', 'assistant', 0)],
      reasoning,
    )
    expect(before.map((message) => message.id)).toEqual(['u1', 'a1'])

    const after = mergePersistedReasoning(
      [
        persistedMessage('u1', 'user', 0),
        persistedMessage('a1', 'assistant', 0),
        persistedMessage('u2', 'user', 1),
        persistedMessage('a2', 'assistant', 1),
      ],
      reasoning,
    )
    expect(after.map((message) => message.id)).toEqual(['u1', 'a1', 'u2', 'rOld', 'a2'])
  })

  it('interleaves live messages by first-seen arrival order', () => {
    const liveCommands = [
      persistedMessage('cmd2', 'system', 0, { messageType: 'commandExecution' }),
    ]
    const liveAgent = [
      persistedMessage('agent1', 'assistant', 0, { messageType: 'agentMessage.live' }),
      persistedMessage('agent3', 'assistant', 0, { messageType: 'agentMessage.live' }),
    ]
    // 到达顺序：agent1 先到（上一轮 computed 已注册），随后 cmd2、agent3。
    mergeLiveMessages('thread-x', [[], [], [], [liveAgent[0]]], [])
    const merged = mergeLiveMessages('thread-x', [[], liveCommands, [], liveAgent], [])
    expect(merged.map((message) => message.id)).toEqual(['agent1', 'cmd2', 'agent3'])
  })

  it('inserts live messages with a known turn index before the next user turn', () => {
    const persisted = [
      persistedMessage('u1', 'user', 0, { turnId: 't0' }),
      persistedMessage('u2', 'user', 1, { turnId: 't1' }),
    ]
    const live = [persistedMessage('a1', 'assistant', 0, { messageType: 'agentMessage.live', turnId: 't0' })]

    const merged = mergeThreadMessageStreams('thread-turn-insert', persisted, [], [live], [])

    expect(merged.map((message) => message.id)).toEqual(['u1', 'a1', 'u2'])
  })

  it('appends live messages with an unknown turn index', () => {
    const persisted = [persistedMessage('u1', 'user', 0)]
    const live = [persistedMessage('a1', 'assistant', 9, { messageType: 'agentMessage.live' })]

    const merged = mergeThreadMessageStreams('thread-unknown-turn', persisted, [], [live], [])

    expect(merged.map((message) => message.id)).toEqual(['u1', 'a1'])
  })

  it('drops live messages whose id already exists in persisted', () => {
    const persisted = [persistedMessage('cmd1', 'system', 0, { messageType: 'commandExecution' })]
    const live = [persistedMessage('cmd1', 'system', 0, { messageType: 'commandExecution' })]
    const merged = mergeLiveMessages('thread-y', [live], persisted)
    expect(merged.map((message) => message.id)).toEqual([])
  })
})

// round-87：线程详情的服务端 model 只用来「初始化本线程没有显式选择」的情形。
// 判据必须是「线程自身键」而非含兜底读的宽判据（兜底读会把新线程默认算成本线程的
// 选择），否则本线程模型的水合会被挡住；反之若完全不加判据，用户切了模型但还没
// 发送就刷新/重开线程，选择会被服务端旧值改回去。
describe('thread model hydration vs explicit per-thread selection', () => {
  function installHydrationState(threadId: string, serverModel: string) {
    installTestWindow()
    gatewayMocks.resumeThread.mockResolvedValue({
      model: serverModel,
      modelProvider: '',
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('keeps the model the user picked for the thread instead of the server model', async () => {
    const state = installHydrationState('thread-pick', 'server-model')
    state.setSelectedModelIdForThread('thread-pick', 'picked-model')

    await state.loadMessages('thread-pick')

    expect(state.readModelIdForThread('thread-pick')).toBe('picked-model')
  })

  it('adopts the server model when the thread has no explicit selection', async () => {
    const state = installHydrationState('thread-inherit', 'server-model')

    await state.loadMessages('thread-inherit')

    expect(state.readModelIdForThread('thread-inherit')).toBe('server-model')
  })
})

describe('rollbackSelectedThread clears the thinking archive of removed turns', () => {
  it('drops the reverted turn reasoning from the persisted archive (round-142)', async () => {
    // round-142：在 Thinking 中停止再回退时，成功路径此前只清 live reasoning，
    // localStorage 里的持久存档会留下已删除轮次的思考块 → 刷新后又被并回消息列表。
    // 这里断言成功回退后该轮的 thinking 存档确实从持久化里被移除。
    const threadId = 'thread-rollback-reasoning'
    installTestWindow({
      'codex-web-local.thread-reasoning.v1': JSON.stringify({
        [threadId]: [
          {
            id: 'reasoning:local:rollback:1',
            role: 'system',
            text: 'thinking for the reverted turn',
            messageType: 'reasoning',
            reasoning: { summary: [], content: ['thinking for the reverted turn'] },
            turnId: 'turn-2',
            turnIndex: 1,
          },
        ],
      }),
    })
    // 本用例位于文件末尾，先前用例可能残留 mockResolvedValueOnce 队列；先 mockReset
    // 再设桩，保证自包含（vi.clearAllMocks() 不清 once 队列）。
    gatewayMocks.subscribeCodexNotifications.mockReset().mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockReset().mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockReset().mockResolvedValue({ groups: [], nextCursor: null })
    // loadMessages 走 `resumeThread ?? getThreadDetail`：不设桩会吃到别的用例残留的
    // 非空 resume 返回（空 messages），必须显式给 null 才会回落到 getThreadDetail。
    gatewayMocks.resumeThread.mockReset().mockResolvedValue(null)
    gatewayMocks.listThreadTurnIdPage.mockReset().mockResolvedValue({ turnIds: [], complete: false })
    gatewayMocks.getThreadDetail.mockReset().mockResolvedValue({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          text: 'do the thing',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        },
        {
          id: 'agent-1',
          role: 'assistant',
          text: 'done',
          messageType: 'agentMessage',
          turnId: 'turn-2',
          turnIndex: 1,
        },
      ],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1 },
      hasMoreOlder: false,
    })
    gatewayMocks.revertThread.mockReset().mockResolvedValue([
      {
        id: 'user-1',
        role: 'user',
        text: 'do the thing',
        messageType: 'userMessage',
        turnId: 'turn-1',
        turnIndex: 0,
      },
    ])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.loadMessages(threadId)
    expect(state.messages.value.some((message) => message.messageType === 'reasoning')).toBe(true)

    await state.rollbackSelectedThread('turn-2')

    const storage = (globalThis as unknown as {
      window: { localStorage: { getItem(key: string): string | null } }
    }).window.localStorage
    const archive = JSON.parse(storage.getItem('codex-web-local.thread-reasoning.v1') ?? '{}') as Record<
      string,
      Array<{ turnId?: string }>
    >
    expect((archive[threadId] ?? []).some((message) => message.turnId === 'turn-2')).toBe(false)
    expect(state.messages.value.some((message) => message.messageType === 'reasoning')).toBe(false)
  })
})

// round-184：编辑保存「点了没反应」的根因收口 —— 回退必须给出显式状态，且
// 「服务端已删」的判据不能只信 thread/turns/list：0.162.1 在**读不到 rollout** 时
// 也回「0 轮 + nextCursor 空」，被当成「已删除」后走本地对齐，强制重读又把轮次
// 装回来，调用方于是既不重发也不给提示（App 侧只写进无渲染位的 error）。
describe('rollbackSelectedThread returns an explicit status (round-184)', () => {
  function buildDetail(includeFirstTurn: boolean) {
    const messages = [
      ...(includeFirstTurn
        ? [{
          id: 'user-1',
          role: 'user',
          text: 'do the thing',
          messageType: 'userMessage',
          turnId: 'turn-1',
          turnIndex: 0,
        }]
        : []),
      {
        id: 'agent-2',
        role: 'assistant',
        text: 'done',
        messageType: 'agentMessage',
        turnId: 'turn-2',
        turnIndex: 1,
      },
    ]
    return {
      messages,
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: includeFirstTurn ? { 'turn-1': 0, 'turn-2': 1 } : { 'turn-2': 1 },
      hasMoreOlder: false,
    }
  }

  function installHarness(threadId: string) {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue(buildDetail(true))
    gatewayMocks.interruptThreadTurn.mockResolvedValue(null)
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.revertThread.mockResolvedValue(buildDetail(false).messages)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('returns "reverted" on the happy path', async () => {
    const state = installHarness('thread-r184-ok')
    await state.loadMessages('thread-r184-ok')

    await expect(state.rollbackSelectedThread('turn-1')).resolves.toBe('reverted')
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-r184-ok', 'turn-1')
  })

  it('returns "failed" when thread/revert throws', async () => {
    const state = installHarness('thread-r184-fail')
    await state.loadMessages('thread-r184-fail')
    gatewayMocks.revertThread.mockRejectedValue(new Error('boom'))

    await expect(state.rollbackSelectedThread('turn-1')).resolves.toBe('failed')
  })

  it('returns "no-thread" without a selected thread', async () => {
    installTestWindow()
    const state = useDesktopState()
    await expect(state.rollbackSelectedThread('turn-1')).resolves.toBe('no-thread')
  })

  it('returns "no-persisted" when no persisted turn carries an index', async () => {
    installTestWindow()
    gatewayMocks.subscribeCodexNotifications.mockImplementation(() => vi.fn())
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'user-x', role: 'user', text: 'no index', messageType: 'userMessage', turnId: 'turn-x' }],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-r184-noindex')
    await state.loadMessages('thread-r184-noindex')

    await expect(state.rollbackSelectedThread('turn-x')).resolves.toBe('no-persisted')
  })

  // 回归：探针回「complete 且 0 轮」被旧代码当成「服务端已删」，随后强制重读又把
  // 轮次装回来 —— 旧实现此时直接 return，编辑保存静默失败。现在必须落到真实 revert。
  it('falls through to thread/revert when the "gone" probe is contradicted by the forced reload', async () => {
    const state = installHarness('thread-r184-falsegone')
    await state.loadMessages('thread-r184-falsegone')
    gatewayMocks.listThreadTurnIdPage.mockResolvedValue({ turnIds: [], complete: true })
    // 强制重读仍然能看到 turn-1 ⇒ 探针的「已删除」结论不成立
    gatewayMocks.getThreadDetail.mockResolvedValue(buildDetail(true))

    await expect(state.rollbackSelectedThread('turn-1')).resolves.toBe('reverted')
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-r184-falsegone', 'turn-1')
  })

  it('reports "reconciled" (and skips thread/revert) when the turn really is gone', async () => {
    const state = installHarness('thread-r184-reallygone')
    await state.loadMessages('thread-r184-reallygone')
    gatewayMocks.listThreadTurnIdPage.mockResolvedValue({ turnIds: ['turn-2'], complete: true })
    gatewayMocks.getThreadDetail.mockResolvedValue(buildDetail(false))

    await expect(state.rollbackSelectedThread('turn-1')).resolves.toBe('reconciled')
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
  })
})

// round-186：用户报「线上偶尔明明结束了还在 thinking」。`turn/completed` 是清转圈的
// 唯一入口，一旦它落在 WS 断线窗口里就永久丢失（没有补偿路径，只能刷新页面）。
// 这里锁定两条兜底：①`thread/status/changed` 的 idle/systemError 直接收口；
// ②线程列表快照里服务端的 `inProgress` 与本地对账（带「快照早于本轮开始」的竞态保护）。
describe('round-186 stuck thinking reconciliation', () => {
  function installThinkingThread(threadId = 'thread-1') {
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-1',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }],
      nextCursor: null,
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    return state
  }

  it('clears the live overlay when thread/status/changed reports idle', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const state = installThinkingThread()
    await state.loadMessages('thread-1')
    expect(state.selectedLiveOverlay.value).not.toBeNull()

    state.startPolling()
    notificationHandler?.({ method: 'thread/status/changed', params: { threadId: 'thread-1', status: { type: 'idle' } } })

    expect(state.selectedLiveOverlay.value).toBeNull()
  })

  it('keeps the overlay when the status change still reports active', async () => {
    installTestWindow()
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const state = installThinkingThread()
    await state.loadMessages('thread-1')

    state.startPolling()
    notificationHandler?.({
      method: 'thread/status/changed',
      params: { threadId: 'thread-1', status: { type: 'active', activeFlags: [] } },
    })

    expect(state.selectedLiveOverlay.value).not.toBeNull()
  })

  // 用户补充的现场事实：刷新页面后就正常了。刷新之所以有效，是因为重新
  // loadMessages 会拿服务端的 `inProgress` 覆盖本地残留的 true
  // （useDesktopMessageHistoryLoading:297）。这条把「刷新能修」固化下来 ——
  // 它同时也是本轮所有兜底失效时的最后一道。
  it('self-heals on a plain re-load once the server reports the thread idle (refresh path)', async () => {
    installTestWindow()
    const state = installThinkingThread()
    await state.loadMessages('thread-1')
    expect(state.selectedLiveOverlay.value).not.toBeNull()

    // 这一轮其实早结束了，只是 `turn/completed` 丢了：服务端现在说 idle。
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      turnIndexByTurnId: {},
      hasMoreOlder: false,
    })
    await state.loadMessages('thread-1', { force: true })

    expect(state.selectedLiveOverlay.value).toBeNull()
  })

  it('clears a stuck turn when a later thread-list snapshot reports the thread idle', async () => {
    installTestWindow()
    const state = installThinkingThread()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    try {
      await state.loadMessages('thread-1')
      expect(state.selectedLiveOverlay.value).not.toBeNull()

      // 列表请求发出于本地「开始」之后 ⇒ 快照必然包含这一轮，说 idle 就是真结束了。
      nowSpy.mockReturnValue(2_000)
      await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

      expect(state.selectedLiveOverlay.value).toBeNull()
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('re-fetches the thread list on ready and clears a turn that ended while disconnected', async () => {
    installTestWindow()
    // `ready` 之后的收口走 syncFromNotifications 的防抖分支，这里让定时器立刻执行。
    vi.mocked(window.setTimeout).mockImplementation(((callback: TimerHandler) => {
      if (typeof callback === 'function') {
        void Promise.resolve().then(() => callback())
      }
      return 1
    }) as typeof window.setTimeout)
    let notificationHandler: ((notification: { method: string; params?: unknown }) => void) | undefined
    gatewayMocks.subscribeCodexNotifications.mockImplementation((handler) => {
      notificationHandler = handler as typeof notificationHandler
      return vi.fn()
    })
    const state = installThinkingThread()
    // 首次加载：列表里这一轮还在跑（对账不应该清）。
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({
        groups: [{ projectName: 'project', threads: [{ ...thread('thread-1', '/tmp/project'), inProgress: true }] }],
        nextCursor: null,
      })
      .mockResolvedValue({
        groups: [{ projectName: 'project', threads: [thread('thread-1', '/tmp/project')] }],
        nextCursor: null,
      })
    await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)
    await state.loadMessages('thread-1')
    expect(state.selectedLiveOverlay.value).not.toBeNull()

    state.startPolling()
    // `ready` = WS 重连；断线期间这轮已经结束，`turn/completed` 永久丢了。
    // 把时钟推后，避免「列表快照与本地开始同毫秒」被竞态守卫挡下。
    nowSpy.mockReturnValue(5_000)
    const callsBeforeReady = gatewayMocks.getThreadGroupsPage.mock.calls.length
    notificationHandler?.({ method: 'ready', params: {} })

    try {
      // `recoverBridgeState` 是 `void` 触发的，用微任务轮转把它跑完。
      for (let index = 0; index < 12 && state.selectedLiveOverlay.value !== null; index += 1) {
        await Promise.resolve()
      }
      expect(state.selectedLiveOverlay.value).toBeNull()
      // 旧实现里列表已加载过就不会再取（`hasLoadedThreads` 为真），这条断言锁住「重连必重取」。
      expect(gatewayMocks.getThreadGroupsPage.mock.calls.length).toBeGreaterThan(callsBeforeReady)
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('trusts a snapshot that was issued before the turn started only when it proves the turn ended', async () => {
    installTestWindow()
    const state = installThinkingThread()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(2_000)
    try {
      await state.loadMessages('thread-1')
      expect(state.selectedLiveOverlay.value).not.toBeNull()

      // 快照发出时刻早于本地开始时刻（响应晚到）⇒ 它看不到这一轮，不能据此收口。
      nowSpy.mockReturnValue(1_500)
      await state.refreshAll({ includeSelectedThreadMessages: false, forceThreadRefresh: true })

      expect(state.selectedLiveOverlay.value).not.toBeNull()
    } finally {
      nowSpy.mockRestore()
    }
  })
})
