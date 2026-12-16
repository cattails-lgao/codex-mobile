<template>
  <section
    class="conversation-root"
    :data-thread-id="props.activeThreadId"
    @contextmenu.capture="handleConversationContextMenu"
    @click="handleCodeCopyActivate"
    @keydown.enter="handleCodeCopyActivate"
  >
    <div v-if="isLoading && messages.length > 0" class="conversation-switching-bar" role="status">
      {{ t('Loading messages...') }}
    </div>
    <p v-if="isLoading && messages.length === 0" class="conversation-loading">{{ t('Loading messages...') }}</p>
    <p
      v-if="isSlowOpen"
      class="conversation-loading conversation-loading-slow"
      role="status"
    >
      {{ t('Still loading — the first open of a large history can take a while.') }}
    </p>

    <p
      v-if="messages.length === 0 && pendingRequests.length === 0 && !liveOverlay && !isSlowOpen"
      class="conversation-empty"
    >
      {{ t('No messages in this thread yet. Type a message below to get started.') }}
    </p>

    <ul ref="conversationListRef" class="conversation-list" @scroll="onConversationScroll">
      <li v-if="hasMoreAbove" class="conversation-load-more">
        <button
          type="button"
          class="load-more-button"
          :disabled="isLoadingMore || isLoadingPersistedAbove"
          @click="loadMoreAbove"
        >
          {{ isLoadingMore || isLoadingPersistedAbove ? t('Loading…') : t('Load earlier messages') }}
        </button>
      </li>
      <li v-if="hasColdTurns" class="conversation-load-more conversation-warm-collapse">
        <button type="button" class="load-more-button" :disabled="isLoadingMore" @click="nextColdPage">
          {{ t('Load earlier ({n} turns)', { n: coldTurnCount }) }}
        </button>
      </li>
      <template v-for="turn in renderTurns" :key="turn.key">
      <!-- 批 3c（round-165）：hot 区顶哨兵 li —— 恒渲染（独立于下方渲染 guard），
           顶边 = warm 区底界（3b recomputeWarmWindow 的锚，位值与旧「首个 li.conversation-turn
           顶边」完全一致），也是 hot 窗顶占位的挂点前身。h-0 ⇒ 只贡献一个 flex gap。 -->
      <li
        v-if="turn.warm === undefined && turn.key === hotSentinelKey"
        aria-hidden="true"
        class="conversation-hot-anchor"
      />
      <!-- 批 3c：hot 窗顶占位 li —— 补回被跳过的上方 hot 块高度
           （公式 H = Σh + (k−1)·g，见 hotTurnWindow.ts computeHotSpacers）。 -->
      <li
        v-if="turn.warm === undefined && turn.key === hotFirstRenderedKey && hotTopSpacerPx > 0"
        aria-hidden="true"
        class="conversation-hot-spacer-top"
        :style="{ height: `${hotTopSpacerPx}px` }"
      />
      <template v-if="turn.warm ? isWarmTurnRendered(turn.warm.turn) : isHotTurnRendered(turn.key)">
        <li
          v-if="turn.timeDividerLabel"
          class="conversation-item conversation-item-time-divider"
          data-role="system"
          data-message-type="timeDivider"
          :data-hot-block="turn.key"
          :style="warmFirstLiStyle(turn, true)"
        >
          <TimeDivider :label="turn.timeDividerLabel" />
        </li>
        <li
          v-for="(divider, dividerIndex) in turn.leadingDividers ?? []"
          :key="`${turn.key}-leading-${(divider.to ?? '')}-${(divider.from ?? '')}`"
          class="conversation-item conversation-item-model-switch"
          data-role="system"
          data-message-type="modelSwitch"
          :data-hot-block="turn.key"
          :style="warmFirstLiStyle(turn, !turn.timeDividerLabel && dividerIndex === 0)"
        >
          <ModelSwitchDivider :from="divider.from" :to="divider.to" />
        </li>
        <ThreadTurn
          :turn-key="turn.key"
          :warm="turn.warm"
          :warm-items="turn.warmItems"
          :request="turn.request"
          :process-items="turn.processItems"
          :final-item="turn.finalItem"
          :file-change-anchor-ids="turn.fileChangeAnchorIds"
          :duration-ms="turnDurationMs(turn)"
        >
        <template #warm-card="{ warm }">
          <li
            :id="questionAnchorId(warm.turn)"
            class="conversation-item conversation-item-warm-card"
            data-role="system"
            data-message-type="warmTurn"
            :style="warmFirstLiStyle(turn, !turn.timeDividerLabel && !(turn.leadingDividers?.length))"
          >
            <div class="message-row" data-role="system">
              <div class="message-stack" data-role="system">
                <WarmTurnCard
                  :user-text="warm.userText"
                  :assistant-preview="warm.assistantPreview"
                  :tool-count="warm.toolCount"
                  :expanded="warm.expanded"
                  @toggle="toggleWarmTurn(warm.turn)"
                />
              </div>
            </div>
          </li>
        </template>
        <template #file-change="{ anchorMessageId }">
          <div class="message-row" data-role="system" data-message-type="fileChange">
            <div class="message-stack" data-role="system">
              <FileChangeSummaryBlock
                v-if="isFileChangeSummaryVisible(readAnchoredFileChangeSummaryById(anchorMessageId))"
                :summary="readAnchoredFileChangeSummaryById(anchorMessageId)"
                :expanded="isFileChangeSummaryExpandedById(anchorMessageId)"
                :cwd="props.cwd"
                :actionable="isFileChangeActionable(readAnchoredFileChangeSummaryById(anchorMessageId))"
                :action-status="fileChangeActionStatus(readAnchoredFileChangeSummaryById(anchorMessageId))"
                :action-error-text="fileChangeActionErrorText(readAnchoredFileChangeSummaryById(anchorMessageId))"
                :next-action="fileChangeNextAction(readAnchoredFileChangeSummaryById(anchorMessageId))"
                :action-label="fileChangeActionLabel(readAnchoredFileChangeSummaryById(anchorMessageId))"
                @toggle="toggleFileChangeSummaryById(anchorMessageId)"
                @open-diff="openDiffViewer(readAnchoredFileChangeSummaryById(anchorMessageId), $event)"
                @request-action="requestFileChangeAction(readAnchoredFileChangeSummaryById(anchorMessageId), $event)"
                @request-file-action="requestFileChangeFileAction(readAnchoredFileChangeSummaryById(anchorMessageId), $event)"
              />
            </div>
          </div>
        </template>
        <template #default="{ item, section }">
        <template v-for="message in [item.message]" :key="message.id">
      <template v-if="isFoldStart(message) && !emptyFoldStartIds.has(message.id)">
      <li
        class="conversation-item conversation-item-fold"
        data-role="system"
        data-message-type="processFold"
      >
        <div class="message-row" data-role="system">
          <div class="message-stack" data-role="system">
            <ProcessFold
              :label="foldLabelFor(message)"
              :running="foldRunningFor(message)"
              :has-outside-content="foldHasOutsideFor(message)"
            >
              <template v-for="toolItem in aggregatedFoldItemsFor(message)" :key="toolItemKey(toolItem)">
                <ToolBatchBlock
                  v-if="toolItem.type === 'batch'"
                  :kind="toolItem.kind"
                  :messages="toolItem.messages"
                />
                <template v-else>
                  <template v-for="foldMessage in [toolItem.message]" :key="foldMessage.id">
                    <template
                      v-if="!hiddenGroupedCommandIds.has(foldMessage.id) && !hiddenFileChangeMessageIds.has(foldMessage.id)"
                    >
                      <div v-if="isCommandMessage(foldMessage)" class="work-block-list">
                        <WorkBlockItem
                          v-for="(cmd, cmdIndex) in getWorkBlockCommands(foldMessage)"
                          :key="`work-cmd-${cmd.id}`"
                          :command="cmd"
                          :step-index="cmdIndex"
                          :expanded="isCommandExpanded(cmd)"
                          :compact="isCommandCompact(cmd)"
                          :output-condensed="isCommandOutputCondensed(cmd)"
                          @toggle="toggleCommandExpand(cmd)"
                        />
                      </div>
                      <ToolCallRow v-else-if="isToolCallMessage(foldMessage)" :message="foldMessage" />
                      <ReasoningBlock
                        v-else-if="isReasoningMessage(foldMessage)"
                        :message="foldMessage"
                        :expanded="isReasoningExpanded(foldMessage)"
                        :content-html="renderMarkdownBlocksAsHtml(foldMessage.text)"
                        @toggle="toggleReasoningExpand(foldMessage)"
                      />
                    </template>
                  </template>
                </template>
              </template>
            </ProcessFold>
          </div>
        </div>
      </li>
      </template>
      <template
        v-else-if="!isFoldMember(message)
          && !hiddenGroupedCommandIds.has(message.id)
          && !hiddenFileChangeMessageIds.has(message.id)
          && !(isWorkedMessage(message) && hiddenWorkedTurnIds.has(message.turnId ?? ''))
          && !shouldOmitEmptyGenericMessage(message)"
      >
      <li
        :id="messageAnchorId(message)"
        class="conversation-item"
        :class="{
          'conversation-item-request': section === 'request',
          'conversation-item-process': section === 'process' || item.presentation === 'process',
          'conversation-item-final': section === 'final' || item.presentation === 'final-assistant',
          'conversation-item-plan': item.presentation === 'plan',
        }"
        :data-role="message.role"
        :data-message-type="message.messageType || ''"
      >
        <div v-if="isCompactionPendingMessage(message)" class="message-row thread-compaction-row" data-role="system">
          <div class="thread-compaction-inline thread-compaction-inline--pending" role="status">
            <span class="thread-compaction-spinner" aria-hidden="true" />
            <span>{{ t('Compacting thread context…') }}</span>
          </div>
        </div>
        <div v-else-if="isCompactionDoneMessage(message)" class="message-row thread-compaction-row" data-role="system">
          <div class="thread-compaction-inline thread-compaction-inline--done" role="status">{{ t('Context compacted') }}</div>
        </div>
        <div v-else-if="isCommandMessage(message)" class="message-row" data-role="system">
          <div class="message-stack" data-role="system">
            <div class="work-block-list">
              <WorkBlockItem
                v-for="(cmd, cmdIndex) in getWorkBlockCommands(message)"
                :key="`work-cmd-${cmd.id}`"
                :command="cmd"
                :step-index="cmdIndex"
                :expanded="isCommandExpanded(cmd)"
                :compact="isCommandCompact(cmd)"
                :output-condensed="isCommandOutputCondensed(cmd)"
                @toggle="toggleCommandExpand(cmd)"
              />
            </div>
          </div>
        </div>

        <ToolCallRow v-else-if="isToolCallMessage(message)" :message="message" />

        <div
          v-else-if="isFileChangeMessage(message)"
          class="message-row"
          :data-role="message.role"
          :data-message-type="message.messageType || ''"
        >
          <div class="message-stack" :data-role="message.role">
            <article class="message-body" :data-role="message.role">
              <FileChangeSummaryBlock
                v-if="isFileChangeSummaryVisible(readStandaloneFileChangeSummary(message))"
                :summary="readStandaloneFileChangeSummary(message)"
                :expanded="isFileChangeSummaryExpanded(message)"
                :cwd="props.cwd"
                :actionable="isFileChangeActionable(readStandaloneFileChangeSummary(message))"
                :action-status="fileChangeActionStatus(readStandaloneFileChangeSummary(message))"
                :action-error-text="fileChangeActionErrorText(readStandaloneFileChangeSummary(message))"
                :next-action="fileChangeNextAction(readStandaloneFileChangeSummary(message))"
                :action-label="fileChangeActionLabel(readStandaloneFileChangeSummary(message))"
                @toggle="toggleFileChangeSummary(message)"
                @open-diff="openDiffViewer(readStandaloneFileChangeSummary(message), $event)"
                @request-action="requestFileChangeAction(readStandaloneFileChangeSummary(message), $event)"
                @request-file-action="requestFileChangeFileAction(readStandaloneFileChangeSummary(message), $event)"
              />
            </article>
          </div>
        </div>

        <div v-else-if="item.presentation === 'plan'" class="message-row" data-role="system" data-message-type="plan">
          <div class="message-stack" data-role="system">
            <article class="thread-plan-record">
              <div class="thread-plan-record-header">{{ t('Plan') }}</div>
              <p v-if="readPlanData(message)?.explanation" class="thread-plan-record-explanation">{{ readPlanData(message)?.explanation }}</p>
              <ol v-if="readPlanData(message)?.steps.length" class="thread-plan-record-steps">
                <li v-for="(step, stepIndex) in readPlanData(message)?.steps" :key="`${message.id}-plan-${stepIndex}`" :data-status="step.status">
                  <span class="thread-plan-record-marker" aria-hidden="true">{{ planStepCopyMarker(step.status) }}</span>
                  <span>{{ step.step }}</span>
                </li>
              </ol>
            </article>
          </div>
        </div>
        <!-- round-140：代理注记（多代理 sendInput 投递 / 子代理回报 / 环境注入）。
             这类条目在服务端就是 userMessage，此前被渲染成右侧用户气泡，观感上像"我说过这句话"。 -->
        <div
          v-else-if="item.presentation === 'agent-note'"
          class="message-row thread-agent-note-row"
          data-role="system"
          data-message-type="agentNote"
        >
          <div class="message-stack" data-role="system">
            <article class="thread-agent-note">
              <div class="thread-agent-note-header">{{ t('Agent note') }}</div>
              <div class="thread-agent-note-body" v-html="renderMarkdownBlocksAsHtml(message.text)" />
            </article>
          </div>
        </div>
        <div v-else class="message-row" :class="{ 'message-row-final': item.presentation === 'final-assistant' }" :data-role="message.role" :data-message-type="message.messageType || ''">
          <div class="message-stack" :data-role="message.role">
            <article class="message-body" :data-role="message.role">
              <ul
                v-if="message.images && message.images.length > 0"
                class="message-image-list"
                :class="{ 'message-generated-image-list': message.messageType === 'imageView' }"
                :data-role="message.role"
              >
                <li v-for="imageUrl in message.images" :key="imageUrl" class="message-image-item">
                  <button class="message-image-button" type="button" @click="openImageModal(imageUrl)">
                    <video
                      v-if="isVideoMediaUrl(imageUrl)"
                      class="message-image-preview message-video-preview"
                      :class="{ 'message-generated-image-preview': message.messageType === 'imageView' }"
                      :src="imageUrl"
                      controls
                      preload="metadata"
                    />
                    <img
                      v-else
                      class="message-image-preview"
                      :class="{ 'message-generated-image-preview': message.messageType === 'imageView' }"
                      :src="imageUrl"
                      :alt="message.messageType === 'imageView' ? 'Generated image' : 'Message image preview'"
                      loading="lazy"
                    />
                  </button>
                </li>
              </ul>

              <div v-if="message.fileAttachments && message.fileAttachments.length > 0" class="message-file-attachments">
                <span v-for="att in message.fileAttachments" :key="`${message.id}:${att.path}`" class="message-file-chip">
                  <span class="message-file-chip-icon">📄</span>
                  <a
                    class="message-file-link message-file-chip-name"
                    :href="toBrowseUrl(att.path)"
                    target="_blank"
                    rel="noopener noreferrer"
                    :title="att.path"
                  >
                    {{ att.label }}
                  </a>
                </span>
              </div>

              <div v-if="message.imageAttachmentIds && message.imageAttachmentIds.length > 0" class="message-file-attachments">
                <span
                  v-for="attachmentId in message.imageAttachmentIds"
                  :key="`${message.id}:${attachmentId}`"
                  class="message-file-chip message-image-attachment-chip"
                  :title="attachmentId"
                >
                  <span class="message-file-chip-icon">🖼</span>
                  <span class="message-file-chip-name">{{ t('Image attachment (preview unavailable)') }}</span>
                </span>
              </div>

              <div v-if="message.audioAttachmentIds && message.audioAttachmentIds.length > 0" class="message-file-attachments">
                <span
                  v-for="attachmentId in message.audioAttachmentIds"
                  :key="`${message.id}:${attachmentId}`"
                  class="message-file-chip message-audio-attachment-chip"
                  :title="attachmentId"
                >
                  <span class="message-file-chip-icon">🎵</span>
                  <span class="message-file-chip-name">{{ t('Audio attachment (preview unavailable)') }}</span>
                </span>
              </div>

              <div v-if="message.skills && message.skills.length > 0" class="message-skill-attachments">
                <a
                  v-for="skill in message.skills"
                  :key="`${message.id}:${skill.path}`"
                  class="message-skill-chip"
                  :href="toBrowseUrl(skill.path)"
                  :title="skill.path"
                >
                  <span class="message-skill-chip-prefix">{{ t('Skill') }}</span>
                  <span class="message-skill-chip-name">{{ skill.name }}</span>
                </a>
              </div>

              <div v-if="message.audioSources && message.audioSources.length > 0" class="message-audio-attachments">
                <audio
                  v-for="(source, sourceIndex) in message.audioSources"
                  :key="`${message.id}:audio:${sourceIndex}`"
                  class="message-audio-player"
                  controls
                  preload="metadata"
                  :src="source"
                ></audio>
              </div>

              <div v-if="message.mentions && message.mentions.length > 0" class="message-file-attachments">
                <span
                  v-for="mention in message.mentions"
                  :key="`${message.id}:mention:${mention.name}:${mention.path}`"
                  class="message-file-chip message-mention-chip"
                  :title="mention.path || mention.name"
                >
                  <span class="message-file-chip-icon">@</span>
                  <span class="message-file-chip-name">{{ mention.name }}</span>
                </span>
              </div>

              <article v-if="message.text.length > 0" class="message-card" :data-role="message.role">
                <div v-if="message.isAutomationRun" class="automation-message-label">
                  <span>Sent via automation</span>
                  <code v-if="message.automationDisplayName">{{ message.automationDisplayName }}</code>
                </div>
                <div v-if="message.messageType === 'worked'" class="work-summary-wrap" aria-live="polite">
                  <p class="work-summary-text">{{ message.text }}</p>
                </div>
                <ReasoningBlock
                  v-else-if="isReasoningMessage(message)"
                  :message="message"
                  :expanded="isReasoningExpanded(message)"
                  :content-html="renderMarkdownBlocksAsHtml(message.text)"
                  @toggle="toggleReasoningExpand(message)"
                />
                <!-- r187：编辑中 ⇒ 消息内容原地替换为输入框（气泡本体变成编辑器，
                     不再在气泡下方另开一块），保存/取消与失败提示随编辑器留在气泡内。 -->
                <div
                  v-else-if="isEditingMessage(message.id) && editingMessage"
                  class="message-inline-editor message-inline-editor-inplace"
                  data-message-inline-editor
                >
                  <textarea
                    :ref="setInlineEditorTextareaRef"
                    v-model="editingMessage!.text"
                    class="message-inline-editor-textarea"
                    rows="3"
                    @keydown.esc.prevent="cancelInlineEdit"
                  ></textarea>
                  <div class="message-inline-editor-actions">
                    <button
                      type="button"
                      class="message-inline-editor-button message-inline-editor-primary"
                      :disabled="editSaving"
                      @click="confirmInlineEdit"
                    >{{ editSaving ? t('Saving…') : t('Save') }}</button>
                    <button
                      type="button"
                      class="message-inline-editor-button"
                      @click="cancelInlineEdit"
                    >{{ t('Cancel') }}</button>
                  </div>
                  <p
                    v-if="inlineEditFailure"
                    class="message-inline-editor-error"
                    role="alert"
                    data-message-inline-editor-error
                  >{{ inlineEditFailure }}</p>
                  <p class="message-inline-editor-note">{{ t('Saving rolls this turn back and resends it with your changes. Later replies will be removed.') }}</p>
                </div>
                <div
                  v-else
                  class="message-text-flow"
                  v-memo="[message.id, message.text, props.cwd, highlightCacheVersion, markdownImageFailureVersion]"
                >
                  <template v-for="(block, blockIndex) in getMessageBlocks(message)" :key="`block-${blockIndex}`">
                    <p v-if="block.kind === 'paragraph'" class="message-text">
                      <MessageInlineContent :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
                    </p>
                    <component
                      :is="headingTag(block.level)"
                      v-else-if="block.kind === 'heading'"
                      class="message-heading"
                      :class="headingClass(block.level)"
                    >
                      <MessageInlineContent :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
                    </component>
                    <blockquote v-else-if="block.kind === 'blockquote'" class="message-blockquote">
                      <MessageInlineContent :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
                    </blockquote>
                    <ul v-else-if="block.kind === 'unorderedList'" class="message-list message-list-unordered">
                      <li v-for="(item, itemIndex) in block.items" :key="`ul-${blockIndex}-${itemIndex}`" class="message-list-item">
                        <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
                      </li>
                    </ul>
                    <ul v-else-if="block.kind === 'taskList'" class="message-list message-task-list">
                      <li v-for="(item, itemIndex) in block.items" :key="`task-${blockIndex}-${itemIndex}`" class="message-task-item">
                        <span class="message-task-checkbox" :data-checked="item.checked">{{ item.checked ? '☑' : '☐' }}</span>
                        <div class="message-list-item-text">
                          <MessageInlineContent :segments="getInlineSegments(item.text)" :to-browse-url="toBrowseUrl" />
                        </div>
                      </li>
                    </ul>
                    <ol
                      v-else-if="block.kind === 'orderedList'"
                      class="message-list message-list-ordered"
                      :start="block.start"
                    >
                      <li v-for="(item, itemIndex) in block.items" :key="`ol-${blockIndex}-${itemIndex}`" class="message-list-item">
                        <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
                      </li>
                    </ol>
                    <div v-else-if="block.kind === 'table'" class="message-table-wrap">
                      <table class="message-table">
                        <thead>
                          <tr>
                            <th
                              v-for="(cell, cellIndex) in block.headers"
                              :key="`th-${blockIndex}-${cellIndex}`"
                              class="message-table-head-cell"
                              :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
                            >
                              <MessageInlineContent :segments="getInlineSegments(cell)" :to-browse-url="toBrowseUrl" />
                            </th>
                          </tr>
                        </thead>
                        <tbody v-if="block.rows.length > 0">
                          <tr v-for="(row, rowIndex) in block.rows" :key="`tr-${blockIndex}-${rowIndex}`" class="message-table-body-row">
                            <td
                              v-for="(cell, cellIndex) in row"
                              :key="`td-${blockIndex}-${rowIndex}-${cellIndex}`"
                              class="message-table-cell"
                              :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
                            >
                              <MessageInlineContent :segments="getInlineSegments(cell)" :to-browse-url="toBrowseUrl" />
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <div v-else-if="block.kind === 'codeBlock'" class="message-code-block">
                      <div class="message-code-bar">
                        <span v-if="block.language" class="message-code-language">{{ block.language }}</span>
                        <span
                          class="message-code-copy"
                          role="button"
                          tabindex="0"
                          data-code-copy
                        >{{ t('Copy') }}</span>
                      </div>
                      <pre class="message-code-pre"><code class="hljs" v-html="renderCachedHighlightedCodeAsHtml(block.language, block.value)"></code></pre>
                    </div>
                    <hr v-else-if="block.kind === 'thematicBreak'" class="message-divider" />
                    <p v-else-if="isMarkdownImageFailed(message.id, blockIndex)" class="message-text">{{ block.markdown }}</p>
                    <button
                      v-else
                      class="message-image-button"
                      type="button"
                      @click="openImageModal(block.url)"
                    >
                      <video
                        v-if="isVideoMediaUrl(block.url)"
                        class="message-image-preview message-video-preview message-markdown-image"
                        :src="block.url"
                        controls
                        preload="metadata"
                      />
                      <img
                        v-else
                        class="message-image-preview message-markdown-image"
                        :src="block.url"
                        :alt="block.alt || 'Embedded message image'"
                        loading="lazy"
                        @error="onMarkdownImageError(message.id, blockIndex)"
                      />
                    </button>
                  </template>
                </div>
                <a
                  v-if="isTurnErrorMessage(message)"
                  class="turn-error-feedback"
                  :href="feedbackMailto"
                  @click="prepareTurnErrorFeedback($event, message.text)"
                >
                  {{ t('Send feedback') }}
                </a>
              </article>

              <MessageToolbar
                v-if="section !== 'process' && !isEditingMessage(message.id)"
                :role="message.role"
                :show-edit="showEditMessageButton(message)"
                :show-fork="showForkResponseButton(message)"
                :show-copy="showCopyResponseButton(message) || isCopyableUserMessage(message)"
                :copied="copiedResponseAnchorId === message.id"
                :timestamp="formatMessageTimestamp(message.turnStartedAtIso)"
                @edit="editMessage(message.id)"
                @fork="forkResponse(message.id)"
                @copy="message.role === 'user' ? copyUserMessage(message.id) : copyResponse(message.id)"
              />


            </article>
          </div>
        </div>
      </li>
      </template>
      </template>
      </template>
      </ThreadTurn>
        <li
          v-for="divider in turn.dividers ?? []"
          :key="`${turn.key}-divider-${(divider.to ?? '')}-${(divider.from ?? '')}`"
          class="conversation-item conversation-item-model-switch"
          data-role="system"
          data-message-type="modelSwitch"
          :data-hot-block="turn.key"
        >
          <ModelSwitchDivider :from="divider.from" :to="divider.to" />
        </li>
        <!-- 批 3b（round-163）：窗底占位 li —— 补回被跳过的折叠块高度，
             使 scrollHeight 与全量渲染逐位一致（公式见 warmTurnWindow.ts）。 -->
        <li
          v-if="turn.key === warmLastRenderedKey && warmBottomSpacerPx > 0"
          class="conversation-warm-spacer-bottom"
          :style="{ height: `${warmBottomSpacerPx}px` }"
          aria-hidden="true"
        />
        <!-- 批 3c（round-165）：hot 窗底占位 li —— 补回被跳过的下方 hot 块高度。 -->
        <li
          v-if="turn.warm === undefined && turn.key === hotLastRenderedKey && hotBottomSpacerPx > 0"
          aria-hidden="true"
          class="conversation-hot-spacer-bottom"
          :style="{ height: `${hotBottomSpacerPx}px` }"
        />
      </template>
      </template>
      <LiveOverlayItem v-if="liveOverlay" :overlay="liveOverlay" :feedback-mailto="feedbackMailto" />
      <li ref="bottomAnchorRef" class="conversation-bottom-anchor" />
    </ul>

    <QuestionJumpBar
      :anchors="questionAnchors"
      :active-turn="activeQuestionTurn"
      @jump="jumpToQuestion"
    />

    <button
      v-if="showJumpToLatestButton"
      type="button"
      class="jump-to-latest-button"
      :title="t('Jump to latest')"
      :aria-label="t('Jump to latest output')"
      @click="jumpToLatest"
    >
      <IconTablerArrowUp class="icon-svg jump-to-latest-icon" />
    </button>

    <div v-if="modalImageUrl.length > 0" class="image-modal-backdrop" @click="closeImageModal">
      <div class="image-modal-content" @click.stop>
        <button class="image-modal-close" type="button" :aria-label="t('Close image preview')" @click="closeImageModal">
          <IconTablerX class="icon-svg" />
        </button>
        <video
          v-if="modalIsVideo"
          class="image-modal-image"
          :src="modalImageUrl"
          controls
          autoplay
        />
        <img v-else class="image-modal-image" :src="modalImageUrl" :alt="t('Expanded message image')" />
      </div>
    </div>

    <FileLinkContextMenu
      :visible="isFileLinkContextMenuVisible"
      :x="fileLinkContextMenuX"
      :y="fileLinkContextMenuY"
      :browse-url="fileLinkContextBrowseUrl"
      :edit-url="fileLinkContextEditUrl"
      @close="closeFileLinkContextMenu"
    />

    <DiffViewer
      :change="activeDiffViewerChange"
      :changes="diffViewerChanges"
      :lines="activeDiffViewerLines"
      :is-mobile="isMobile"
      :is-file-list-open="isDiffViewerFileListOpen"
      :cwd="props.cwd"
      @close="closeDiffViewer"
      @select-change="selectDiffViewerChange"
      @toggle-file-list="toggleDiffViewerFileList"
      @close-file-list="closeDiffViewerFileList"
    />

    <!-- round-174：sr-only「Latest response」（对齐桌面端 26.1013 virtualized-turn-list：
         composer 前的不可见标题；焦点进入其后方区域时升入 Tab 序，聚焦即送至最新回复）。 -->
    <h4
      ref="latestResponseHeadingRef"
      class="sr-only m-0 select-none"
      :tabindex="latestResponseHeadingTab"
      @focus="onLatestResponseHeadingFocus"
    >{{ t('Latest response') }}</h4>
  </section>
  <ConfirmDialog
    :visible="pendingConfirm !== null"
    :title="pendingConfirmTitle"
    :message="pendingConfirmMessage"
    confirm-label="Confirm"
    danger
    @confirm="confirmPendingAction"
    @cancel="pendingConfirm = null"
  />
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { UiFileChange, UiLiveOverlay, UiMessage, UiPlanStep, UiServerRequest } from '../../types/codex'
import { updateThreadFileChanges } from '../../api/codexGateway'
import { useFeedbackDiagnostics } from '../../composables/useFeedbackDiagnostics'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { readPlanData } from '../../utils/plan'
import { formatTimeDividerLabel, selectTimeDividerTurnKeys } from '../../utils/timeDividers'
import { headingClass, headingTag } from '../../utils/conversationPaths'
import {
  DEFAULT_BOTTOM_THRESHOLD_PX,
  getScrollDistanceFromBottomPx,
  getScrollTopForDistanceFromBottomPx,
  isScrollAtBottomPx,
  readScrollMetricsPx,
} from '../../utils/conversationScrollDistance'
import {
  buildFileChangeCopyText as buildFileChangeCopyTextCore,
  displayFileChangePath as displayFileChangePathCore,
  type TurnFileChangeSummary,
} from '../../utils/conversationFileChanges'
import { createFileChangeSummaries } from './useFileChangeSummaries'
import { createReplyCopyFork } from './useReplyCopyFork'
import { createCommandExecutionDisplay } from './useCommandExecutionDisplay'
import { createFileChangeActionMachine } from './useFileChangeActionMachine'
import { createFileLinkContextMenu } from './useFileLinkContextMenu'
import { createMessageImageDisplay } from './useMessageImageDisplay'
import { copyTextToClipboard } from '../../utils/clipboard'

function buildFileChangeCopyText(summary: TurnFileChangeSummary | null): string {
  return buildFileChangeCopyTextCore(summary, props.cwd, t)
}

function displayFileChangePath(pathValue: string): string {
  return displayFileChangePathCore(pathValue, props.cwd)
}

import IconTablerArrowUp from '../icons/IconTablerArrowUp.vue'
import IconTablerX from '../icons/IconTablerX.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import DiffViewer from './DiffViewer.vue'
import FileChangeSummaryBlock from './FileChangeSummaryBlock.vue'
import FileLinkContextMenu from './FileLinkContextMenu.vue'
import LiveOverlayItem from './LiveOverlayItem.vue'
import ModelSwitchDivider from './ModelSwitchDivider.vue'
import TimeDivider from './TimeDivider.vue'
import MessageInlineContent from './MessageInlineContent.vue'
import MessageToolbar from './MessageToolbar.vue'
import ProcessFold from './ProcessFold.vue'
import QuestionJumpBar, { type QuestionAnchor } from './QuestionJumpBar.vue'
import ReasoningBlock from './ReasoningBlock.vue'
import ToolBatchBlock from './ToolBatchBlock.vue'
import ToolCallRow from './ToolCallRow.vue'
import ThreadTurn, {
  type ConversationTurnItem,
  type WarmTurnRenderData,
} from './ThreadTurn.vue'
import WarmTurnCard from './WarmTurnCard.vue'
import WorkBlockItem from './WorkBlockItem.vue'
import {
  buildProcessFoldLabel,
  buildProcessFolds,
  isProcessFoldEmpty,
  type ProcessFoldItem,
} from '../../utils/conversationFolds'
import { shouldOmitEmptyGenericMessage as shouldOmitEmptyGenericBodyMessage } from '../../utils/messageContent'
import {
  planWarmWindow,
  type WarmBlockSpec,
  type WarmWindowPlan,
} from '../../utils/warmTurnWindow'
import {
  planHotWindow,
  type HotBlockSpec,
  type HotWindowPlan,
} from '../../utils/hotTurnWindow'
import {
  buildTurnGroups,
  buildTurnRenderGroups,
  compactQuestionText,
  createWarmLayerState,
  messagesForTurnsFrom,
  warmColdPageForTurn,
  warmLayerForSession,
  warmLayerWithColdPageAtLeast,
  warmLayerWithExpandedTurn,
  warmLayerWithNextColdPage,
  warmPagination,
  warmUserPreview,
  isUserAuthoredMessage,
  type WarmLayerState,
} from '../../utils/transcriptGrouping'
import {
  aggregateToolMessages,
  type ToolRenderItem,
} from '../../utils/toolAggregation'
import { formatTurnDuration } from '../../composables/useDesktopState'
import {
  loadThreadScrollStateMap,
  saveThreadScrollStateMap,
} from '../../composables/useDesktopStatePersistence'
import { sumTurnDurations } from '../../utils/turnDurations'
import { createMarkdownRendering } from './useMarkdownRendering'

const props = defineProps<{
  messages: UiMessage[]
  pendingRequests: UiServerRequest[]
  liveOverlay: UiLiveOverlay | null
  liveTurnId?: string
  isLoading: boolean
  isSlowOpen?: boolean
  activeThreadId: string
  cwd: string
  hasMorePersistedAbove?: boolean
  isLoadingPersistedAbove?: boolean
  loadEarlierMessages?: (threadId: string) => Promise<void>
  // round-184：编辑保存的进行态/失败态由 App 统一持有（回退是它发起的）。
  // 没有这两个 prop 时，真实回退要数秒、失败又只写进无渲染位的 error
  // ⇒ 用户看到的就是「点保存没反应」。
  editSaving?: boolean
  editFailure?: string
}>()

const markdownRendering = createMarkdownRendering({
  getCwd: () => props.cwd,
  isVideoMediaUrl,
})
const {
  highlightCacheVersion,
  hasHighlightLoaded,
  ensureHighlightJsLoaded,
  getInlineSegments,
  toBrowseUrl,
  toEditUrlFromBrowseHref,
  getMessageBlocks,
  renderListItemContentAsHtml,
  renderCachedHighlightedCodeAsHtml,
  renderMarkdownBlocksAsHtml,
  clearRenderCaches,
} = markdownRendering

const commandExecutionDisplay = createCommandExecutionDisplay({
  getMessages: () => props.messages,
  getLiveOverlay: () => props.liveOverlay,
  isCommandMessage,
})
const {
  hiddenGroupedCommandIds,
  isCommandExpanded,
  isCommandCompact,
  isCommandOutputCondensed,
  toggleCommandExpand,
  getWorkBlockCommands,
  pruneCommandIdSets,
} = commandExecutionDisplay
const fileLinkContextMenu = createFileLinkContextMenu({
  toEditUrlFromBrowseHref,
})
const {
  isFileLinkContextMenuVisible,
  fileLinkContextMenuX,
  fileLinkContextMenuY,
  fileLinkContextBrowseUrl,
  fileLinkContextEditUrl,
  handleConversationContextMenu,
  closeFileLinkContextMenu,
} = fileLinkContextMenu
const { isMobile } = useMobile()
const fileChangeSummaries = createFileChangeSummaries({
  getMessages: () => props.messages,
  getLiveTurnId: () => props.liveTurnId ?? '',
  isFileChangeMessage,
  isCopyableAssistantMessage,
  isReasoningMessage,
  isPlanMessage,
  isFoldMember,
  getHiddenGroupedCommandIds: () => hiddenGroupedCommandIds.value,
  isMobile: () => isMobile.value,
})
const {
  anchoredFileChangeSummaryByAnchorId,
  hiddenFileChangeMessageIds,
  isDiffViewerFileListOpen,
  diffViewerChanges,
  activeDiffViewerChange,
  activeDiffViewerLines,
  toggleFileChangeSummary,
  isFileChangeSummaryExpanded,
  openDiffViewer,
  closeDiffViewer,
  toggleDiffViewerFileList,
  closeDiffViewerFileList,
  selectDiffViewerChange,
  readAnchoredFileChangeSummaryById,
  isFileChangeSummaryExpandedById,
  toggleFileChangeSummaryById,
  readAnchoredFileChangeSummary,
  readStandaloneFileChangeSummary,
  isFileChangeSummaryVisible,
  pruneFileChangeSummaryIds,
} = fileChangeSummaries
const replyCopyFork = createReplyCopyFork({
  getMessages: () => props.messages,
  isCopyableAssistantMessage,
  isPlanMessage,
  planStepCopyMarker,
  buildFileChangeCopyText,
  getAnchoredFileChangeSummaries: () => anchoredFileChangeSummaryByAnchorId.value,
})
const {
  copiedResponseAnchorId,
  forkableTurnIndexByAnchorId,
  showCopyResponseButton,
  isCopyableUserMessage,
  copyUserMessage,
  showForkResponseButton,
  copyResponse,
} = replyCopyFork
const { buildFeedbackMailto, feedbackMailtoBase, recordVisibleFailure } = useFeedbackDiagnostics()
const { t } = useUiLanguage()
const feedbackMailto = feedbackMailtoBase()

// round-106：消息行时间戳（turn.startedAt，0.157 #47114）。当天只显示时分，
// 跨天带月日；无法解析返回空串（工具栏随之不展示时间）。
function formatMessageTimestamp(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  if (sameDay) return time
  const monthDay = date.toLocaleDateString([], { month: '2-digit', day: '2-digit' })
  return `${monthDay} ${time}`
}

// round-94: code floors (mockup .bar) carry a copy control. Both render paths — the
// per-block template and ReasoningBlock's v-html — emit <span data-code-copy>, so a
// single delegated listener on the root covers both. The copied acknowledgement lives
// on the trigger's text so it also works inside the sanitized v-html subtree.
const copyFeedbackTimers = new WeakMap<HTMLElement, number>()

async function handleCodeCopyActivate(event: Event): Promise<void> {
  const target = event.target as HTMLElement | null
  const trigger = target?.closest<HTMLElement>('[data-code-copy]')
  if (!trigger) return
  const code = trigger.closest('.message-code-block')?.querySelector('code')
  if (!code) return
  try {
    await copyTextToClipboard(code.textContent ?? '')
  } catch {
    return
  }
  trigger.textContent = t('Copied')
  trigger.dataset.copied = 'true'
  const previous = copyFeedbackTimers.get(trigger)
  if (previous !== undefined) window.clearTimeout(previous)
  copyFeedbackTimers.set(trigger, window.setTimeout(() => {
    trigger.textContent = t('Copy')
    delete trigger.dataset.copied
    copyFeedbackTimers.delete(trigger)
  }, 1600))
}


function prepareTurnErrorFeedback(event: MouseEvent, message: string): void {
  recordVisibleFailure(message)
  const target = event.currentTarget
  if (target instanceof HTMLAnchorElement) {
    target.href = buildFeedbackMailto()
  }
}

function isCommandMessage(message: UiMessage): boolean {
  return message.messageType === 'commandExecution' && !!message.commandExecution
}

function isCompactionPendingMessage(message: UiMessage): boolean {
  return message.messageType === 'compaction.pending'
}

function isCompactionDoneMessage(message: UiMessage): boolean {
  return message.messageType === 'compaction.done'
}

function isPlanMessage(message: UiMessage): boolean {
  return message.messageType === 'plan' || message.messageType === 'plan.live'
}

function isModelSwitchMessage(message: UiMessage): boolean {
  return message.messageType === 'modelSwitch'
}

function isReasoningMessage(message: UiMessage): boolean {
  return message.messageType === 'reasoning' && Boolean(message.reasoning)
}

const expandedReasoningIds = ref<Set<string>>(new Set())

function isReasoningExpanded(message: UiMessage): boolean {
  return expandedReasoningIds.value.has(message.id)
}

function toggleReasoningExpand(message: UiMessage): void {
  const next = new Set(expandedReasoningIds.value)
  if (next.has(message.id)) next.delete(message.id)
  else next.add(message.id)
  expandedReasoningIds.value = next
}

function isToolCallMessage(message: UiMessage): boolean {
  return message.messageType === 'toolCall' && Boolean(message.toolCall)
}

function isTurnErrorMessage(message: UiMessage): boolean {
  return message.messageType === 'turnError'
}

function isFileChangeMessage(message: UiMessage): boolean {
  return message.messageType === 'fileChange'
    && message.fileChangeStatus === 'completed'
    && Array.isArray(message.fileChanges)
    && message.fileChanges.length > 0
}

// round-70：推演消息（agentMessage 等）若文本为空、又无图片/附件/技能，会落到通用
// 正文分支渲染出一个完全空的 <li>。这里仅在走通用正文分支（非 command/toolCall/
// fileChange/compaction/plan）时调用 shouldOmitEmptyGenericMessage：无任何内容 → 省略空行。
function shouldOmitEmptyGenericMessage(message: UiMessage): boolean {
  if (
    isCommandMessage(message)
    || isToolCallMessage(message)
    || isFileChangeMessage(message)
    || isCompactionPendingMessage(message)
    || isCompactionDoneMessage(message)
    || message.messageType === 'plan'
  ) {
    return false
  }
  return shouldOmitEmptyGenericBodyMessage(message)
}

function isCopyableAssistantMessage(message: UiMessage): boolean {
  return message.role === 'assistant'
    && !isCommandMessage(message)
    && message.messageType !== 'worked'
    && !(message.messageType ?? '').endsWith('.live')
}

const emit = defineEmits<{
  forkThread: [payload: { threadId: string; turnIndex: number }]
  rollback: [payload: { turnId: string }]
  editMessage: [payload: { turnId: string; text: string }]
  respondServerRequest: [payload: { id: number; result?: unknown; error?: { code?: number; message: string } }]
  fileChangesChanged: [threadId: string]
}>()

const conversationListRef = ref<HTMLElement | null>(null)
const bottomAnchorRef = ref<HTMLElement | null>(null)
// round-174：无障碍「Latest response」——动态 tabindex 的 sr-only 标题（默认 -1 不占
// Tab 序；焦点进入其后方区域时升 0，前向 Tab 按下瞬间降回 -1，与桌面端同款配对）。
const latestResponseHeadingRef = ref<HTMLElement | null>(null)
const latestResponseHeadingTab = ref<-1 | 0>(-1)
const messageImageDisplay = createMessageImageDisplay({ isVideo: isVideoMediaUrl })
const {
  modalImageUrl,
  modalIsVideo,
  markdownImageFailureVersion,
  isMarkdownImageFailed,
  onMarkdownImageError,
  openImageModal,
  closeImageModal,
} = messageImageDisplay
const fileChangeActionMachine = createFileChangeActionMachine({
  getActiveThreadId: () => props.activeThreadId,
  getCwd: () => props.cwd,
  onFileChangesChanged: () => emit('fileChangesChanged', props.activeThreadId),
  updateThreadFileChanges,
  t,
})
const {
  fileChangeActionKey,
  isFileChangeActionable,
  fileChangeActionStatus,
  fileChangeActionErrorText,
  fileChangeNextAction,
  fileChangeActionLabel,
  runFileChangeAction,
  resetFileChangeActions,
} = fileChangeActionMachine

type PendingFileChangeConfirm = {
  kind: 'file-change'
  summary: TurnFileChangeSummary | null
  action: 'undo' | 'redo'
  filePaths?: string[]
  filePathLabel?: string
}
const pendingConfirm = ref<PendingFileChangeConfirm | null>(null)
const pendingConfirmTitle = computed(() => {
  const pending = pendingConfirm.value
  if (!pending) return ''
  return pending.action === 'undo' ? t('Undo file changes?') : t('Redo file changes?')
})
const pendingConfirmMessage = computed(() => {
  const pending = pendingConfirm.value
  if (!pending) return ''
  if (pending.filePathLabel) {
    return pending.action === 'undo'
      ? t('Undo the changes to {file}? This modifies the working tree and Codex cannot revert it automatically.', { file: pending.filePathLabel })
      : t('Redo the changes to {file}? This reapplies the edits to the working tree.', { file: pending.filePathLabel })
  }
  return pending.action === 'undo'
    ? t('Undo the file changes from this turn? This modifies the working tree and Codex cannot revert it automatically.')
    : t('Redo the file changes from this turn? This reapplies the edits to the working tree.')
})
const toolQuestionAnswers = ref<Record<string, string>>({})
const toolQuestionOtherAnswers = ref<Record<string, string>>({})
const mcpElicitationAnswers = ref<Record<string, string | number | boolean | string[]>>({})
const autoFollowOutput = ref(true)
// 距底坐标（round-153 · 批 3a）：贴底判定 / 滚到底 / 贴底维持统一走
// utils/conversationScrollDistance（阈值 = 该模块的 DEFAULT_BOTTOM_THRESHOLD_PX = 16，
// 语义与旧式 scrollHeight - (scrollTop + clientHeight) <= 16 逐位一致）。
let conversationScrollFrame = 0
let bottomLockFrame = 0
let bottomLockFramesLeft = 0
let conversationScrollPromise: Promise<void> | null = null
const trackedPendingImages = new WeakSet<HTMLImageElement>()

// hot/warm/cold 三区（阶段 B）：hot 区 = 最后 HOT_TURNS 轮全量渲染；其前轮次进 warm
// （折叠摘要卡，单轮展开）与 cold（前端分页，Load earlier 按钮逐页展示）。
const HOT_TURNS = 30
const WARM_PAGE_SIZE = 20
const LOAD_MORE_SCROLL_THRESHOLD_PX = 200

const warmLayerState = ref<WarmLayerState>(createWarmLayerState(props.activeThreadId))
const activeWarmLayer = computed(() => warmLayerForSession(warmLayerState.value, props.activeThreadId))

const isLoadingMore = ref(false)

// ---------------------------------------------------------------------------
// round-173：按线程滚动状态持久化（跨会话恢复阅读位；桌面端 parity 表「滚动状态
// 持久化」行）。保存 = 冷页深度 + 展开 warm 轮 + 距底读数 + hot 实测高度种子，
// 节流写 localStorage（scroll 时 ≤2s 一次；切走线程 / pagehide / 卸载时冲刷）。
// 恢复 = 打开线程时取回：warmLayerState 直接用存档冷页深度重建（warm spacer 是
// 实测常量 ⇒ 不需要展开任何卡），高度缓存播种（RO 会重测，脏种子只影响窗口边界
// 选取），距底读数 > 贴底阈值时关一次 autoFollow 并在消息渲染后按距底写回。
// 守卫：isLoading（容器还是空壳）、恢复未落位、warmLayerState 未切到当前线程
// （切换竞态窗口内 props.activeThreadId 已变而 sessionKey 还是旧值 ⇒ 不保存，
// 防止把旧线程的几何记到新线程名下）。
// ---------------------------------------------------------------------------
const THREAD_SCROLL_STATE_SAVE_THROTTLE_MS = 2000
const THREAD_SCROLL_STATE_RESTORE_FRAMES = 4

let lastThreadScrollStateSaveAt = 0
let threadScrollStateSaveFrame = 0
let threadScrollStateSaveTimer: ReturnType<typeof setTimeout> | null = null
let threadScrollStateRestoreFrame = 0
let threadScrollStateRestoreFramesLeft = 0
const pendingScrollRestorePx = ref<number | null>(null)

function captureThreadScrollStateSnapshot(threadId: string): { coldPage: number; expandedWarmTurns: number[]; distanceFromBottomPx: number; hotHeights: Record<string, number> } | null {
  const container = conversationListRef.value
  if (!container || props.isLoading || props.activeThreadId !== threadId) return null
  if (activeWarmLayer.value.sessionKey !== threadId) return null
  if (pendingScrollRestorePx.value != null) return null
  const warm = activeWarmLayer.value
  const hotHeights: Record<string, number> = {}
  for (const [key, heightPx] of hotHeightCache.value) {
    if (!key || !Number.isFinite(heightPx) || heightPx <= 0) continue
    hotHeights[key] = Math.round(heightPx * 100) / 100
  }
  return {
    coldPage: warm.coldPage,
    expandedWarmTurns: [...warm.expandedWarmTurns],
    distanceFromBottomPx: getScrollDistanceFromBottomPx(readScrollMetricsPx(container)),
    hotHeights,
  }
}

function saveThreadScrollStateNow(threadId: string = props.activeThreadId): void {
  const snapshot = captureThreadScrollStateSnapshot(threadId)
  if (!snapshot) return
  const map = loadThreadScrollStateMap()
  map[threadId] = {
    v: 1,
    coldPage: snapshot.coldPage,
    expandedWarmTurns: snapshot.expandedWarmTurns,
    distanceFromBottomPx: snapshot.distanceFromBottomPx,
    hotHeights: snapshot.hotHeights,
    savedAt: Date.now(),
  }
  saveThreadScrollStateMap(map)
  lastThreadScrollStateSaveAt = Date.now()
}

// 节流（带尾沿）：滚动高频触发，2s 窗口；窗口内的后续触发不再丢弃而是排一个尾沿
// 定时器（探针 S1 实证：开线程的贴底保存占住窗口后，随后的滚动保存被静默丢弃，
// 只剩 pagehide 冲刷兜底 ⇒ 阅读位最多 2s 陈旧且依赖导航才落盘）。到期前的那次
// 落盘仍由切走线程 / pagehide / 卸载的冲刷兜底。
function scheduleThreadScrollStateSave(): void {
  if (threadScrollStateSaveFrame) return
  const remaining = THREAD_SCROLL_STATE_SAVE_THROTTLE_MS - (Date.now() - lastThreadScrollStateSaveAt)
  if (remaining <= 0) {
    if (threadScrollStateSaveTimer) {
      clearTimeout(threadScrollStateSaveTimer)
      threadScrollStateSaveTimer = null
    }
    threadScrollStateSaveFrame = requestAnimationFrame(() => {
      threadScrollStateSaveFrame = 0
      saveThreadScrollStateNow()
    })
    return
  }
  if (!threadScrollStateSaveTimer) {
    threadScrollStateSaveTimer = setTimeout(() => {
      threadScrollStateSaveTimer = null
      scheduleThreadScrollStateSave()
    }, remaining + 10)
  }
}

// 恢复的滚动写入：autoFollow 已关 ⇒ 没有别的写入方；按距底坐标立滚动位，
// 再连补数帧（3b/3c 窗口计划与图片占位会让 scrollHeight 在首帧后继续变，
// 距底写法天然收敛：每帧重读 metrics 重算，不需要记基线）。
function runThreadScrollStateRestoreFrame(): void {
  const container = conversationListRef.value
  const distancePx = pendingScrollRestorePx.value
  threadScrollStateRestoreFrame = 0
  if (!container || distancePx == null) {
    threadScrollStateRestoreFramesLeft = 0
    return
  }
  const metrics = readScrollMetricsPx(container)
  if (metrics.scrollHeightPx > metrics.clientHeightPx) {
    container.scrollTop = getScrollTopForDistanceFromBottomPx(metrics, distancePx)
  }
  threadScrollStateRestoreFramesLeft -= 1
  if (threadScrollStateRestoreFramesLeft > 0) {
    threadScrollStateRestoreFrame = requestAnimationFrame(runThreadScrollStateRestoreFrame)
  } else {
    pendingScrollRestorePx.value = null
  }
}

function scheduleThreadScrollStateRestore(): void {
  if (pendingScrollRestorePx.value == null || threadScrollStateRestoreFrame) return
  threadScrollStateRestoreFramesLeft = THREAD_SCROLL_STATE_RESTORE_FRAMES
  threadScrollStateRestoreFrame = requestAnimationFrame(runThreadScrollStateRestoreFrame)
}

function onPageHideFlushScrollState(event?: Event): void {
  if (event?.type === 'visibilitychange' && document.visibilityState !== 'hidden') return
  if (threadScrollStateSaveFrame) {
    cancelAnimationFrame(threadScrollStateSaveFrame)
    threadScrollStateSaveFrame = 0
  }
  if (threadScrollStateSaveTimer) {
    clearTimeout(threadScrollStateSaveTimer)
    threadScrollStateSaveTimer = null
  }
  saveThreadScrollStateNow()
}

const filteredMessages = computed(() =>
  props.messages.filter((message) => !isPlanMessage(message) && !isModelSwitchMessage(message)),
)

const turnGroups = computed(() => buildTurnGroups(filteredMessages.value))

const warmPaginationResult = computed(() =>
  warmPagination({
    turnCount: turnGroups.value.length,
    hotTurns: HOT_TURNS,
    pageSize: WARM_PAGE_SIZE,
    coldPage: activeWarmLayer.value.coldPage,
  }),
)

const warmStartTurn = computed(() => warmPaginationResult.value.warmStartTurn)
const warmEndTurn = computed(() => warmPaginationResult.value.warmEndTurn)
const coldTurnCount = computed(() => warmPaginationResult.value.coldTurnCount)
const hasColdTurns = computed(() => coldTurnCount.value > 0)
const expandedWarmTurns = computed(() => activeWarmLayer.value.expandedWarmTurns)

type RenderMessageItem = ConversationTurnItem

type ConversationRenderTurn = {
  key: string
  warm?: WarmTurnRenderData
  warmItems: RenderMessageItem[]
  request?: RenderMessageItem
  processItems: RenderMessageItem[]
  fileChangeAnchorIds: string[]
  finalItem?: RenderMessageItem
  /** round-74：跟随在本轮（切换发生时那轮真实消息）之后渲染的模型切换分割栏。 */
  dividers?: { from?: string; to?: string }[] | undefined
  /** round-74：本轮之前渲染的模型切换分割栏（切换发生在无消息处 / 锚点未命中）。 */
  leadingDividers?: { from?: string; to?: string }[] | undefined
  /** round-149（批 1）：本轮之前渲染的时间分隔（跨天 / 距上一条分隔栏 ≥30 分钟）。 */
  timeDividerLabel?: string | undefined
}

// Warm 继续使用既有扁平展开，Hot 改为真正的 request / process / final turn 容器。
const renderTurns = computed<ConversationRenderTurn[]>(() => {
  const messages = filteredMessages.value
  const groups = turnGroups.value
  const turns: ConversationRenderTurn[] = []
  const expanded = expandedWarmTurns.value

  // round-149（批 1）：时间分隔——跨天 / 距上一条分隔栏 ≥30 分钟，在轮次之前插一条。
  // 基准取「上一条已展示分隔栏」而非「上一轮」（差异见 utils/timeDividers.ts 顶部注释）。
  function attachTimeDividers(list: ConversationRenderTurn[]): ConversationRenderTurn[] {
    const readStartedAt = (turn: ConversationRenderTurn): number | null => {
      const iso = turn.request?.message.turnStartedAtIso
        ?? turn.finalItem?.message.turnStartedAtIso
        ?? (typeof turn.warm?.turn === 'number'
          ? groups[turn.warm.turn]?.userItem.turnStartedAtIso
          : undefined)
      if (!iso) return null
      const ms = Date.parse(iso)
      return Number.isFinite(ms) ? ms : null
    }
    const markerKeys = selectTimeDividerTurnKeys(
      list.map((turn) => ({ key: turn.key, timestampMs: readStartedAt(turn) })),
    )
    if (markerKeys.size === 0) return list
    for (const turn of list) {
      if (!markerKeys.has(turn.key)) continue
      const ms = readStartedAt(turn)
      if (ms === null) continue
      turn.timeDividerLabel = formatTimeDividerLabel(ms, { translate: t })
    }
    return list
  }

  // round-74：模型切换分割栏按「切换发生处那条真实消息 id」锚定到包含它的轮次之后渲染。
  // 一个锚点可携带多条分割栏（多次切换落在同一位置）；锚点消息是本轮任意一条真实消息
  // （含 final assistant）即可，而不要求是轮末最后一项——持久化的 worked/耗时消息会被
  // 追加在同轮末尾，导致旧「仅匹配轮末 id」逻辑把分割栏误吞。
  const anchorToDividers = new Map<string, { from?: string; to?: string }[]>()
  const unanchoredDividers: { from?: string; to?: string }[] = []
  for (const marker of props.messages) {
    if (!isModelSwitchMessage(marker)) continue
    const data = { from: marker.modelSwitchFrom, to: marker.modelSwitchTo }
    if (marker.modelSwitchInsertAfterId) {
      const list = anchorToDividers.get(marker.modelSwitchInsertAfterId) ?? []
      list.push(data)
      anchorToDividers.set(marker.modelSwitchInsertAfterId, list)
    } else {
      unanchoredDividers.push(data)
    }
  }
  // 取出落在本轮消息集合内的锚定分割栏（顺序保持，取后从 map 移除避免重复挂载）。
  function takeGroupDividers(items: { message: UiMessage }[]): { from?: string; to?: string }[] {
    const attached: { from?: string; to?: string }[] = []
    for (const item of items) {
      const list = anchorToDividers.get(item.message.id)
      if (list && list.length > 0) {
        attached.push(...list)
        anchorToDividers.delete(item.message.id)
      }
    }
    return attached
  }

  for (let turn = warmStartTurn.value; turn < warmEndTurn.value; turn += 1) {
    const group = groups[turn]
    if (!group) continue
    const warm: WarmTurnRenderData = {
      turn,
      userText: warmUserPreview(group.userItem.text),
      assistantPreview: group.assistantPreview,
      toolCount: group.toolCount,
      expanded: expanded.has(turn),
    }
    const warmItems = expanded.has(turn)
      ? messages.slice(group.startIdx, group.endIdx).map((message) => ({ message }))
      : []
    const warmDividers = takeGroupDividers(
      messages.slice(group.startIdx, Math.min(group.endIdx, messages.length)).map((message) => ({ message })),
    )
    turns.push({
      key: `warm-${turn}`,
      warm,
      warmItems,
      processItems: [],
      fileChangeAnchorIds: [],
      ...(warmDividers.length > 0 ? { dividers: warmDividers } : {}),
    })
  }

  const hotMessages = messagesForTurnsFrom(messages, groups, warmEndTurn.value)
  const firstHotMessage = hotMessages[0]
  if (!firstHotMessage) return attachTimeDividers(turns)
  // round-74：用「已剔除 plan/modelSwitch」的 filtered 消息切片，避免尾部 modelSwitch 分割栏
  // （role=system）混入 hot 区、在 buildTurnRenderGroups 里被并入上一轮次组（Bug B）。
  const hotStartIndex = messages.findIndex((message) => message.id === firstHotMessage.id)
  const hotSourceMessages = hotStartIndex >= 0 ? messages.slice(hotStartIndex) : hotMessages

  for (const group of buildTurnRenderGroups(hotSourceMessages, {
    liveOverlayActive: props.liveOverlay !== null,
    liveTurnId: props.liveTurnId,
  })) {
    const request = group.items.find((item) => item.kind === 'user')
    const finalItem = group.items.find((item) => item.kind === 'final-assistant')
    // round-65：worked（“Worked for X”）消息只用于按 turnId 聚合耗时徽标，
    // 不再作为过程区底部行渲染（耗时已显示在「本轮过程」标题旁）。
    const processItems = group.items
      .filter(
        (item) => item !== request
          && item !== finalItem
          && item.message.messageType !== 'worked',
      )
      .map((item) => ({
        message: item.message,
        presentation: item.kind === 'plan'
          ? 'plan' as const
          : item.kind === 'agent-note'
            ? 'agent-note' as const
            : 'process' as const,
      }))

    const fileChangeAnchorIds = group.items
      .map((item) => item.message.id)
      .filter((messageId) => Boolean(readAnchoredFileChangeSummaryById(messageId)))

    // round-74：切换发生在本轮任意一条真实消息之后 → 在该轮后挂分割栏（锚点消息
    // 即本轮成员即可，不必是轮末最后一项，容忍边界处追加的 worked/耗时消息）。
    const groupDividers = takeGroupDividers(group.items)

    turns.push({
      key: group.key,
      warmItems: [],
      request: request ? { message: request.message } : undefined,
      processItems,
      fileChangeAnchorIds,
      finalItem: finalItem ? { message: finalItem.message, presentation: 'final-assistant' } : undefined,
      ...(groupDividers.length > 0 ? { dividers: groupDividers } : {}),
    })
  }

  // round-74：无锚点或锚点在 warm/cold 区未命中的分割栏（切换发生在无消息处），
  // 统一挂在首条轮次之前；多条按顺序堆叠展示，避免被吞。
  const leadingDividers = [...unanchoredDividers, ...anchorToDividers.values()].flat()
  if (leadingDividers.length > 0) {
    if (turns.length > 0) {
      turns[0] = {
        ...turns[0],
        leadingDividers: [...(turns[0].leadingDividers ?? []), ...leadingDividers],
      }
    } else {
      turns.push({ key: 'leading-divider', warmItems: [], processItems: [], fileChangeAnchorIds: [], leadingDividers })
    }
  }
  return attachTimeDividers(turns)
})

const turnDurations = computed<Record<string, number>>(() => sumTurnDurations(props.messages))

function turnDurationMs(turn: {
  request?: { message: UiMessage }
  finalItem?: { message: UiMessage }
}): number | undefined {
  const turnId = turn.request?.message.turnId ?? turn.finalItem?.message.turnId
  return turnId ? turnDurations.value[turnId] : undefined
}

function nextColdPage(): void {
  const container = conversationListRef.value
  const threadIdAtStart = props.activeThreadId
  // round-172：cold 翻页也是前置插入。此前这里零补偿——是浏览器原生滚动锚定在隐形
  // 兜底；overflow-anchor:none（round-172）关掉后改走与 loadMoreAbove 同款的
  // 锚定元素增量结算。capture 有槽位去重：贴顶甩动连发时只记一次锚。
  if (container) capturePrependScrollAnchor(container)
  warmLayerState.value = warmLayerWithNextColdPage(warmLayerState.value, props.activeThreadId)
  if (container) schedulePrependSettlement(threadIdAtStart)
}

function toggleWarmTurn(turn: number): void {
  warmLayerState.value = warmLayerWithExpandedTurn(
    warmLayerState.value,
    props.activeThreadId,
    turn,
    !expandedWarmTurns.value.has(turn),
  )
}

// 阶段 C 问题导航 JumpBar：每个轮次（user 消息为界）一个圆点，悬停预览问题文本，
// 点击翻页/展开后滚动到该轮锚点。
const questionAnchors = computed<QuestionAnchor[]>(() =>
  turnGroups.value.map((group, turn) => ({ turn, text: compactQuestionText(group.userItem.text) })),
)

const activeQuestionTurn = computed(() => Math.max(0, questionAnchors.value.length - 1))

const turnIndexByUserMessageId = computed(() => {
  const map = new Map<string, number>()
  turnGroups.value.forEach((group, turn) => {
    map.set(group.userItem.id, turn)
  })
  return map
})

function questionAnchorId(turn: number): string {
  return `question-anchor-${turn}`
}

function messageAnchorId(message: UiMessage): string | undefined {
  const turn = turnIndexByUserMessageId.value.get(message.id)
  if (turn === undefined) return undefined
  // warm/cold 区锚点在 warm-card 头部（含未展开轮），消息 li 只给 hot 区轮次挂锚点，避免重复 id
  if (turn < warmEndTurn.value) return undefined
  return questionAnchorId(turn)
}

function jumpToQuestion(turn: number): void {
  if (turn < warmEndTurn.value) {
    let next = warmLayerState.value
    if (turn < warmStartTurn.value) {
      const neededPage = warmColdPageForTurn({
        turn,
        turnCount: turnGroups.value.length,
        hotTurns: HOT_TURNS,
        pageSize: WARM_PAGE_SIZE,
      })
      next = warmLayerWithColdPageAtLeast(next, props.activeThreadId, neededPage)
    }
    next = warmLayerWithExpandedTurn(next, props.activeThreadId, turn, true)
    warmLayerState.value = next
  } else {
    // 批 3c：hot 区目标轮强制入窗（目标轮可能已被窗口化跳过 ⇒ 锚点不在 DOM）。
    const group = turnGroups.value[turn]
    if (group) {
      const next = new Set(forcedHotTurnKeys.value)
      next.add(`turn-${group.userItem.id}`)
      forcedHotTurnKeys.value = next
    }
  }
  autoFollowOutput.value = false
  // 批 3b：目标轮刚被展开 ⇒ 依赖「展开块强制入窗」才会在 DOM 里。窗口重算走的是
  // watch → nextTick → rAF 的异步链，可能晚于下面这个 nextTick ⇒ 在此同步重算一次，
  // 让本次 nextTick 渲染出的 DOM 已包含目标轮（重复计算幂等，rAF 链随后照常收敛）。
  recomputeWarmWindow()
  recomputeHotWindow()
  void nextTick().then(() => {
    const container = conversationListRef.value
    const el = document.getElementById(questionAnchorId(turn))
    if (!container || !el) return
    const rect = el.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    const top = container.scrollTop + rect.top - containerRect.top - 12
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  })
}

// Process Fold 只在实际可见的 Warm 展开消息与 Hot 消息中计算；不依赖 turn 容器，避免与文件变更摘要形成响应式循环。
const renderedMessagesForFolds = computed(() => {
  const messages = filteredMessages.value
  const groups = turnGroups.value
  const rendered: UiMessage[] = []
  for (let turn = warmStartTurn.value; turn < warmEndTurn.value; turn += 1) {
    if (!expandedWarmTurns.value.has(turn)) continue
    const group = groups[turn]
    if (group) rendered.push(...messages.slice(group.startIdx, group.endIdx))
  }
  const hotMessages = messagesForTurnsFrom(messages, groups, warmEndTurn.value)
  const firstHotMessage = hotMessages[0]
  if (!firstHotMessage) return rendered
  const hotStartIndex = messages.findIndex((message) => message.id === firstHotMessage.id)
  rendered.push(...(hotStartIndex >= 0 ? messages.slice(hotStartIndex) : hotMessages))
  return rendered
})

const processFolds = computed(() => buildProcessFolds(renderedMessagesForFolds.value))

const foldByStartId = computed(() => {
  const map = new Map<string, ProcessFoldItem>()
  for (const fold of processFolds.value) {
    const startId = fold.messages[0]?.id ?? ''
    if (startId) map.set(startId, fold)
  }
  return map
})

const foldMemberIds = computed(() => {
  const set = new Set<string>()
  for (const fold of processFolds.value) {
    for (const message of fold.messages) set.add(message.id)
  }
  return set
})

// round-70：whj@2026-09-08 反馈「本轮过程中会出现空的 processFold 块」。根因：
// buildProcessFolds 按「同轮次连续命令/工具」成组，而命令分组（groupedCommandsByLatestId）
// 不区分轮次——当相邻两轮末尾/开头各有命令时，下一轮的 command 成为跨轮命令块的最新命令，
// 本轮折叠的全部命令都被 hiddenGroupedCommandIds 隐藏，折叠成员无一可见 → 渲染出空壳
// processFold。此处把「所有成员均被隐藏」的折叠记为空折叠，模板跳过其 <li> 渲染；其成员
// 内容已在跨轮命令块或文件变更摘要中展示，丢弃空容器不丢数据。
const emptyFoldStartIds = computed(() => {
  const set = new Set<string>()
  const isHidden = (message: UiMessage): boolean =>
    hiddenGroupedCommandIds.value.has(message.id) || hiddenFileChangeMessageIds.value.has(message.id)
  for (const fold of processFolds.value) {
    if (isProcessFoldEmpty(fold, isHidden)) set.add(fold.messages[0]?.id ?? '')
  }
  return set
})

const hiddenWorkedTurnIds = computed(() => {
  const set = new Set<string>()
  for (const fold of processFolds.value) set.add(fold.turnId)
  return set
})

function isFoldStart(message: UiMessage): boolean {
  return foldByStartId.value.has(message.id)
}

function isFoldMember(message: UiMessage): boolean {
  return foldMemberIds.value.has(message.id)
}

function foldMessagesFor(message: UiMessage): UiMessage[] {
  return foldByStartId.value.get(message.id)?.messages ?? []
}

// round-24：fold 的最后一条消息（轮末命令/工具）作为 fileChange 锚点的实际挂载点
function foldTailMessage(message: UiMessage): UiMessage {
  const messages = foldMessagesFor(message)
  return messages[messages.length - 1] ?? message
}

function foldAnchoredFileChangeSummary(message: UiMessage): TurnFileChangeSummary | null {
  return readAnchoredFileChangeSummary(foldTailMessage(message))
}

// 阶段 C 工具聚合：折叠成员序列先经 aggregateToolMessages 拆成「单条/聚合批」再渲染，
// 连续只读工具合并为 ReadOnlyBatch 样式，连续同类 modify/delegate 合并为 ToolGroup 样式。
function aggregatedFoldItemsFor(message: UiMessage): ToolRenderItem[] {
  return aggregateToolMessages(foldMessagesFor(message))
}

function toolItemKey(item: ToolRenderItem): string {
  if (item.type === 'batch') return `tool-batch-${item.kind}-${item.messages[0]?.id ?? ''}`
  return item.message.id
}

function foldLabelFor(message: UiMessage): string {
  const fold = foldByStartId.value.get(message.id)
  return fold ? buildProcessFoldLabel(fold, { t, formatDuration: formatTurnDuration }) : ''
}

function foldRunningFor(message: UiMessage): boolean {
  return foldByStartId.value.get(message.id)?.running ?? false
}

function foldHasOutsideFor(message: UiMessage): boolean {
  return foldByStartId.value.get(message.id)?.hasOutsideContent ?? true
}

function isWorkedMessage(message: UiMessage): boolean {
  return message.messageType === 'worked'
}

const hasMoreAbove = computed(() => props.hasMorePersistedAbove === true)

// ---------------------------------------------------------------------------
// 批 3b（round-163）：折叠态 warm 轮窗口化。
// 设计与实测常量见 src/utils/warmTurnWindow.ts 顶部注释。要点：
//  · 只窗口化「折叠态 warm 块」；展开块强制入窗（真实高度留在 DOM 里），
//    hot 区保持全量渲染 ⇒ scrollToBottom / isAtBottom / loadMoreAbove 补偿等
//    全部滚动原语照旧操作真实 DOM，一行不改。
//  · 被跳过的块全是折叠卡 ⇒ 高度是实测常量（69 / 42，round-163 真机实测偏差 0）
//    ⇒ spacer 把 scrollHeight 补到与全量渲染逐位一致。
//  · jumpToQuestion 必然展开目标轮 ⇒ 强制入窗保证锚点存在 ⇒ getElementById
//    路径原样保留（评估 §三 必解 2 由「强制入窗」消解，不需要布局算距）。
//  · warm 区底边取**实时锚**（热区首个 li.conversation-turn 的顶边）：估算漂移
//    不随块数累积；折叠块常量精确 ⇒ 锚与布局只在展开块估算处有软偏差，
//    由 overscan 吸收。
// -----------------------------------------------------------------------
const WARM_WINDOW_OVERSCAN_PX = 800

const warmWindowPlan = ref<WarmWindowPlan | null>(null)

const warmBlockSpecs = computed<WarmBlockSpec[]>(() =>
  renderTurns.value
    .filter((turn) => turn.warm !== undefined)
    .map((turn) => ({
      turn: turn.warm !== undefined ? turn.warm.turn : -1,
      collapsed: turn.warm !== undefined ? !turn.warm.expanded : true,
      hasTimeDivider: turn.timeDividerLabel !== undefined,
      leadingModelSwitchCount: turn.leadingDividers?.length ?? 0,
      trailingModelSwitchCount: turn.dividers?.length ?? 0,
      hasAssistantPreview: (turn.warm?.assistantPreview ?? '').length > 0,
    })),
)

const warmFirstRenderedKey = computed(() => {
  const plan = warmWindowPlan.value
  if (!plan) return null
  const spec = warmBlockSpecs.value[plan.window.first]
  return spec ? `warm-${spec.turn}` : null
})

const warmLastRenderedKey = computed(() => {
  const plan = warmWindowPlan.value
  if (!plan) return null
  const spec = warmBlockSpecs.value[plan.window.last]
  return spec ? `warm-${spec.turn}` : null
})

const warmTopMarginPx = computed(() => warmWindowPlan.value?.spacers.topMarginPx ?? 0)
const warmBottomSpacerPx = computed(() => warmWindowPlan.value?.spacers.bottomSpacerPx ?? 0)

/** 窗口内的 warm 轮序号集合；plan 为 null（未启用 / 无 warm 区）⇒ null = 全量渲染。 */
const warmRenderedTurnNumbers = computed<Set<number> | null>(() => {
  const plan = warmWindowPlan.value
  if (!plan) return null
  const specs = warmBlockSpecs.value
  const set = new Set<number>()
  for (let i = plan.window.first; i <= plan.window.last; i += 1) {
    const spec = specs[i]
    if (spec) set.add(spec.turn)
  }
  return set
})

/** hot 块恒渲染；warm 块只在窗口内渲染（展开块已被强制入窗）。 */
function isWarmTurnRendered(turnNumber: number): boolean {
  const rendered = warmRenderedTurnNumbers.value
  return rendered === null || rendered.has(turnNumber)
}

/** 窗顶 margin 只挂首个渲染块的第一条 li（timeDivider → leadingDivider 首条 → 卡片 li 的优先序）。 */
function warmFirstLiStyle(
  turn: ConversationRenderTurn,
  isFirstLiOfBlock: boolean,
): { marginTop: string } | undefined {
  if (!isFirstLiOfBlock || turn.key !== warmFirstRenderedKey.value) return undefined
  const px = warmTopMarginPx.value
  if (px <= 0) return undefined
  return { marginTop: `${px}px` }
}

let warmWindowFrame = 0

function scheduleWarmWindowRecompute(): void {
  if (warmWindowFrame) return
  warmWindowFrame = requestAnimationFrame(() => {
    warmWindowFrame = 0
    recomputeWarmWindow()
    recomputeHotWindow()
  })
}

function recomputeWarmWindow(): void {
  const container = conversationListRef.value
  const specs = warmBlockSpecs.value
  if (!container || specs.length === 0) {
    warmWindowPlan.value = null
    return
  }
  // 实时锚：批 3c 起用「hot 区顶哨兵 li」（恒渲染，顶边位值与旧锚——首个
  // li.conversation-turn 顶边——完全一致；hot 块被窗口跳过后旧锚会失真）。
  // 极端时序下哨兵缺失则退回旧锚；再查不到就退回全量渲染（plan = null）。
  const hotAnchor = container.querySelector('.conversation-hot-anchor')
    ?? container.querySelector('li.conversation-turn')
  if (!hotAnchor) {
    warmWindowPlan.value = null
    return
  }
  const listRect = container.getBoundingClientRect()
  const warmBottomScrollY =
    hotAnchor.getBoundingClientRect().top - listRect.top + container.scrollTop
  const viewportBottomDistancePx =
    warmBottomScrollY - (container.scrollTop + container.clientHeight)
  const computedGap = Number.parseFloat(window.getComputedStyle(container).rowGap)
  const gapPx = Number.isFinite(computedGap) && computedGap > 0 ? computedGap : 12
  warmWindowPlan.value = planWarmWindow({
    specs,
    gapPx,
    viewportBottomDistancePx,
    viewportHeightPx: container.clientHeight,
    overscanPx: WARM_WINDOW_OVERSCAN_PX,
  })
}

watch(
  [warmBlockSpecs, hasColdTurns, hasMoreAbove],
  () => {
    // 等 DOM 把新增/移除的块落盘后再量锚，否则读到旧几何。
    void nextTick(scheduleWarmWindowRecompute)
  },
)

// -----------------------------------------------------------------------
// 批 3c（round-165）：hot 轮窗口化。机制与 3b 同构（块窗口 + 占位补高），
// 差异在高度来源：hot 块高度**不可预估** ⇒ 来自 ResizeObserver 实测缓存
// （round-164 的内容观察器兼任测量层，onContentResize → measureHotBlocks）。
// 要点：
//  · 未测块强制入窗（真实 DOM）⇒ spacer 求和只含实测值 ⇒ scrollHeight 守恒；
//  · 缓存 key = turn.key = `turn-<首条 user 消息 id>`（跨追加稳定）；
//    失效：线程切换、容器宽度变化、待载媒体（img 未 complete 时不缓存该块）；
//  · hot 区底边 = bottomAnchorRef 实时锚（底锚恒在 DOM），hot 区顶界 = 哨兵 li
//    （恒渲染，顶边位值与 3b 旧锚完全一致 ⇒ recomputeWarmWindow 改用它）；
//  · jumpToQuestion 的目标轮强制入窗 ⇒ getElementById 语义原样保留。
// -----------------------------------------------------------------------
const HOT_WINDOW_OVERSCAN_PX = 800

const hotWindowPlan = ref<HotWindowPlan | null>(null)
/** hot 块高度缓存（px）。value 用整体替换触发 specs 重算。 */
const hotHeightCache = ref<Map<string, number>>(new Map())
/** 跳转目标强制入窗集合（jumpToQuestion 写入）。 */
const forcedHotTurnKeys = ref<Set<string>>(new Set())

const hotBlockSpecs = computed<HotBlockSpec[]>(() =>
  renderTurns.value
    .filter((turn) => turn.warm === undefined)
    .map((turn) => ({
      key: turn.key,
      measuredHeightPx: hotHeightCache.value.get(turn.key),
    })),
)

/** 首个 hot 块 key（哨兵 li 与占位 li 的挂载判据；与窗口计划无关、恒定）。 */
const hotSentinelKey = computed(() => hotBlockSpecs.value[0]?.key ?? null)

const hotFirstRenderedKey = computed(() => {
  const plan = hotWindowPlan.value
  if (!plan) return null
  const spec = hotBlockSpecs.value[plan.window.first]
  return spec ? spec.key : null
})

const hotLastRenderedKey = computed(() => {
  const plan = hotWindowPlan.value
  if (!plan) return null
  const spec = hotBlockSpecs.value[plan.window.last]
  return spec ? spec.key : null
})

const hotTopSpacerPx = computed(() => hotWindowPlan.value?.spacers.topSpacerPx ?? 0)
const hotBottomSpacerPx = computed(() => hotWindowPlan.value?.spacers.bottomSpacerPx ?? 0)

/** 窗口内 + 强制入窗的 hot 块 key 集合；plan 为 null ⇒ null = 全量渲染。 */
const hotRenderedKeys = computed<Set<string> | null>(() => {
  const plan = hotWindowPlan.value
  if (!plan) return null
  const set = new Set<string>(forcedHotTurnKeys.value)
  for (let i = plan.window.first; i <= plan.window.last; i += 1) {
    const spec = hotBlockSpecs.value[i]
    if (spec) set.add(spec.key)
  }
  return set
})

/** hot 块是否渲染；plan 为 null（无 hot 区 / 观察器降级未测出任何块）⇒ 全量。 */
function isHotTurnRendered(key: string): boolean {
  const rendered = hotRenderedKeys.value
  return rendered === null || rendered.has(key)
}

function recomputeHotWindow(): void {
  const container = conversationListRef.value
  const anchorEl = bottomAnchorRef.value
  const specs = hotBlockSpecs.value
  if (!container || !anchorEl || specs.length === 0) {
    hotWindowPlan.value = null
    return
  }
  const listRect = container.getBoundingClientRect()
  const anchorRect = anchorEl.getBoundingClientRect()
  const computedGap = Number.parseFloat(window.getComputedStyle(container).rowGap)
  const gapPx = Number.isFinite(computedGap) && computedGap > 0 ? computedGap : 12
  // hot 区底边 = 底锚顶边 − gap（gap 属于末块与底锚交界两侧中底锚侧之前的间隙，
  // 与 spacer 公式的约定一致：占位 li 到底锚之间恰好一个 gap）。
  const hotBottomScrollY = anchorRect.top - listRect.top + container.scrollTop - gapPx
  hotWindowPlan.value = planHotWindow({
    specs,
    gapPx,
    viewportBottomDistancePx:
      hotBottomScrollY - (container.scrollTop + container.clientHeight),
    viewportHeightPx: container.clientHeight,
    overscanPx: HOT_WINDOW_OVERSCAN_PX,
    forcedKeys: forcedHotTurnKeys.value,
  })
}

/**
 * 实测 hot 块高度：块内全部 li（data-hot-block periphery + data-turn-key 主 li）
 * 的包围盒高度（首顶 − 末底，分数值，内部 gap 天然包含）。
 * **待载媒体守卫**：块内存在未 complete 的 <img> ⇒ 返回 null（不缓存），
 * 该块保持强制入窗，等 RO 在图片落定后重测 —— 消除「晚到媒体引起 sh 跳变」。
 */
function measureHotBlock(key: string): number | null {
  const container = conversationListRef.value
  if (!container) return null
  const escaped = CSS.escape(key)
  const elements = Array.from(
    container.querySelectorAll(
      `[data-hot-block="${escaped}"], [data-turn-key="${escaped}"]`,
    ),
  )
  if (elements.length === 0) return null
  for (const element of elements) {
    const images = element.querySelectorAll('img')
    for (const image of images) {
      if (!image.complete) return null
    }
  }
  let minTop = Number.POSITIVE_INFINITY
  let maxBottom = Number.NEGATIVE_INFINITY
  for (const element of elements) {
    const rect = element.getBoundingClientRect()
    if (rect.top < minTop) minTop = rect.top
    if (rect.bottom > maxBottom) maxBottom = rect.bottom
  }
  const height = maxBottom - minTop
  return Number.isFinite(height) && height > 0 ? height : null
}

let hotMeasureFrame = 0
let hotMeasurePendingKeys: Set<string> | null = null

/** 批量重测（RO 回调 / 失效后调用；同一 rAF 合并）。 */
function scheduleHotMeasure(keys: Iterable<string>): void {
  if (!hotMeasurePendingKeys) hotMeasurePendingKeys = new Set()
  for (const key of keys) hotMeasurePendingKeys.add(key)
  if (hotMeasureFrame) return
  hotMeasureFrame = requestAnimationFrame(() => {
    hotMeasureFrame = 0
    const pending = hotMeasurePendingKeys
    hotMeasurePendingKeys = null
    if (!pending || pending.size === 0) return
    const container = conversationListRef.value
    if (!container) return
    const next = new Map(hotHeightCache.value)
    let changed = false
    for (const key of pending) {
      // 「不在 DOM」= 无信息（被窗口跳过的块本来就不在 DOM）⇒ 保留缓存。
      // 只有「在 DOM 但量不出有效高度」才算失效（删除 ⇒ 强制入窗重测）。
      const escaped = CSS.escape(key)
      const present = container.querySelector(
        `[data-hot-block="${escaped}"], [data-turn-key="${escaped}"]`,
      )
      if (!present) continue
      const height = measureHotBlock(key)
      if (height === null) {
        if (next.delete(key)) changed = true
        continue
      }
      if (next.get(key) !== height) {
        next.set(key, height)
        changed = true
      }
    }
    if (changed) {
      hotHeightCache.value = next
      void nextTick(scheduleWarmWindowRecompute)
    }
  })
}

// hot 块集合（含缓存高度）变化 ⇒ DOM 落盘后重算两个窗口；线程切换 ⇒ 高度缓存
// 与跳转强制集整体失效（key 是消息 id，跨线程可能撞）。
watch(hotBlockSpecs, () => {
  void nextTick(scheduleWarmWindowRecompute)
})
watch(
  () => props.activeThreadId,
  () => {
    hotHeightCache.value = new Map()
    forcedHotTurnKeys.value = new Set()
    hotWindowPlan.value = null
    // 清缓存后当前窗若已在窗口化态，退回全量渲染（全靠强制入窗）——
    // 重挂/重渲后 RO 重测，随后自然重新窗口化。
    void nextTick(scheduleWarmWindowRecompute)
  },
)

const showJumpToLatestButton = computed(
  () => !autoFollowOutput.value && (props.messages.length > 0 || props.pendingRequests.length > 0 || Boolean(props.liveOverlay)),
)

type ParsedToolQuestion = {
  id: string
  header: string
  question: string
  isSecret: boolean
  isOther: boolean
  options: Array<{ label: string; description: string }>
}
type McpElicitationFieldOption = {
  value: string
  label: string
}
type McpElicitationField = {
  key: string
  label: string
  description: string
  required: boolean
  kind: 'string' | 'number' | 'boolean' | 'singleEnum' | 'multiEnum'
  inputType: string
  options: McpElicitationFieldOption[]
  defaultValue: string | number | boolean | string[]
}

function planStepCopyMarker(status: UiPlanStep['status']): string {
  switch (status) {
    case 'completed':
      return '[x]'
    case 'inProgress':
      return '[~]'
    default:
      return '[ ]'
  }
}


function forkResponse(anchorMessageId: string): void {
  const turnIndex = forkableTurnIndexByAnchorId.value[anchorMessageId]
  if (typeof turnIndex !== 'number') return
  if (!props.activeThreadId) return
  emit('forkThread', {
    threadId: props.activeThreadId,
    turnIndex,
  })
}

const editableTurnIdByMessageId = computed<Record<string, string>>(() => {
  const next: Record<string, string> = {}
  for (const message of props.messages) {
    if (!isUserAuthoredMessage(message) || typeof message.turnIndex !== 'number') continue
    const turnId = typeof message.turnId === 'string' && message.turnId.length > 0 ? message.turnId : ''
    if (!turnId || message.text.trim().length === 0) continue
    next[message.id] = turnId
  }
  return next
})

function showEditMessageButton(message: UiMessage): boolean {
  return typeof editableTurnIdByMessageId.value[message.id] === 'string'
}

// 批 4（round-169）：编辑入口从「确认框 + 回退 + 回填草稿」升级为「内联编辑框 +
// 保存即重发」（桌面同款语义：revert 清理链 + turn/start 带 turnTrigger='edit_user_message'，
// 由 App.vue 的 onEditMessage 编排）。同一时刻最多一条消息处于编辑态。
const editingMessage = ref<{ messageId: string; turnId: string; text: string } | null>(null)
// round-184：最近一次提交保存的编辑内容（用于失败后保留输入、并判定失败提示归属）。
const pendingEdit = ref<{ messageId: string; turnId: string; text: string } | null>(null)
const inlineEditorTextareaRef = ref<HTMLTextAreaElement | null>(null)

function setInlineEditorTextareaRef(el: unknown): void {
  inlineEditorTextareaRef.value = el instanceof HTMLTextAreaElement ? el : null
}

function isEditingMessage(messageId: string): boolean {
  return editingMessage.value?.messageId === messageId
}

watch(editingMessage, async (editing) => {
  if (!editing) return
  await nextTick()
  const textarea = inlineEditorTextareaRef.value
  if (!textarea) return
  textarea.focus()
  textarea.setSelectionRange(textarea.value.length, textarea.value.length)
})

function editMessage(messageId: string): void {
  const turnId = editableTurnIdByMessageId.value[messageId]
  if (!turnId) return
  const message = props.messages.find((item) => item.id === messageId)
  if (!message || message.text.trim().length === 0) return
  editingMessage.value = { messageId, turnId, text: message.text }
}

function cancelInlineEdit(): void {
  editingMessage.value = null
  pendingEdit.value = null
}

function confirmInlineEdit(): void {
  const editing = editingMessage.value
  if (!editing) return
  const text = editing.text.trim()
  const originalText = props.messages.find((item) => item.id === editing.messageId)?.text.trim() ?? ''
  if (!text || text === originalText) {
    // 内容没变：等同取消，不发回退。
    editingMessage.value = null
    pendingEdit.value = null
    return
  }
  // round-184：保存期间**不关闭**编辑器——回退可能要数秒，旧实现先清空编辑器再等
  // 结果，失败时编辑器已经消失、输入内容也丢了，观感就是「点了保存没反应」。
  pendingEdit.value = { messageId: editing.messageId, turnId: editing.turnId, text: editing.text }
  emit('editMessage', { turnId: editing.turnId, text })
}

// round-184：一次保存结束时按结果收尾。成功 ⇒ 关闭编辑器（该轮已被回退重发）；
// 失败 ⇒ 保持打开并把原因显示在编辑器内（App 另会补一条会话内 turn error 行）。
watch(
  () => props.editSaving === true,
  (saving, wasSaving) => {
    if (!wasSaving || saving) return
    if (props.editFailure) return
    editingMessage.value = null
    pendingEdit.value = null
  },
)

// 失败信息只对「刚提交的那条消息」生效，避免串到别的消息的编辑器上。
const inlineEditFailure = computed(() =>
  editingMessage.value && pendingEdit.value && editingMessage.value.messageId === pendingEdit.value.messageId
    ? (props.editFailure ?? '')
    : '',
)

function requestFileChangeAction(summary: TurnFileChangeSummary | null, action: 'undo' | 'redo'): void {
  if (!fileChangeActionKey(summary)) return
  pendingConfirm.value = { kind: 'file-change', summary, action }
}

function requestFileChangeFileAction(summary: TurnFileChangeSummary | null, change: UiFileChange): void {
  if (!summary || !fileChangeActionKey(summary) || !change.path) return
  pendingConfirm.value = {
    kind: 'file-change',
    summary,
    action: 'undo',
    filePaths: [change.path],
    filePathLabel: displayFileChangePath(change.path),
  }
}

function confirmPendingAction(): void {
  const pending = pendingConfirm.value
  pendingConfirm.value = null
  if (!pending) return
  void runFileChangeAction(pending.summary, pending.action, pending.filePaths)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function formatIsoTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleTimeString()
}

function readRequestReason(request: UiServerRequest): string {
  const params = asRecord(request.params)
  const reason = typeof params?.reason === 'string' ? params.reason.trim() : ''
  if (reason) return reason
  const message = typeof params?.message === 'string' ? params.message.trim() : ''
  if (message) return message
  return typeof params?.prompt === 'string' ? params.prompt.trim() : ''
}

function requestDisplayTitle(request: UiServerRequest): string {
  if (request.method === 'item/commandExecution/requestApproval') return t('Command approval required')
  if (request.method === 'item/fileChange/requestApproval') return t('File change approval required')
  if (request.method === 'item/permissions/requestApproval') return t('Permissions approval required')
  if (request.method === 'mcpServer/elicitation/request') return t('MCP server input required')
  if (request.method === 'item/tool/requestUserInput') return t('Input required')
  if (request.method === 'item/tool/call') return t('Tool call waiting for response')
  return request.method
}

function readMcpElicitationServerName(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.serverName === 'string' ? params.serverName.trim() : ''
}

function readMcpElicitationUrl(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.url === 'string' ? params.url.trim() : ''
}

function mcpElicitationAnswerKey(requestId: number, fieldKey: string): string {
  return `${String(requestId)}:${fieldKey}`
}

function readMcpElicitationFields(request: UiServerRequest): McpElicitationField[] {
  const params = asRecord(request.params)
  const requestedSchema = asRecord(params?.requestedSchema)
  const properties = asRecord(requestedSchema?.properties)
  if (!properties) return []

  const required = new Set(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
  )

  return Object.entries(properties)
    .map(([key, value]) => parseMcpElicitationField(key, asRecord(value), required.has(key)))
    .filter((field): field is McpElicitationField => field !== null)
}

function parseMcpElicitationField(
  key: string,
  schema: Record<string, unknown> | null,
  required: boolean,
): McpElicitationField | null {
  if (!schema) return null

  const label = typeof schema.title === 'string' && schema.title.trim().length > 0 ? schema.title.trim() : key
  const description = typeof schema.description === 'string' ? schema.description.trim() : ''
  const type = typeof schema.type === 'string' ? schema.type.trim() : ''

  if (type === 'boolean') {
    return { key, label, description, required, kind: 'boolean', inputType: 'checkbox', options: [], defaultValue: schema.default === true }
  }

  if (type === 'number' || type === 'integer') {
    return {
      key,
      label,
      description,
      required,
      kind: 'number',
      inputType: 'number',
      options: [],
      defaultValue: typeof schema.default === 'number' ? schema.default : '',
    }
  }

  const options = readMcpElicitationOptions(schema)
  if (type === 'array') {
    return {
      key,
      label,
      description,
      required,
      kind: 'multiEnum',
      inputType: 'checkbox',
      options,
      defaultValue: Array.isArray(schema.default)
        ? schema.default.filter((entry): entry is string => typeof entry === 'string')
        : [],
    }
  }

  if (options.length > 0) {
    return {
      key,
      label,
      description,
      required,
      kind: 'singleEnum',
      inputType: 'select',
      options,
      defaultValue: (typeof schema.default === 'string' ? schema.default : '') || options[0]?.value || '',
    }
  }

  return {
    key,
    label,
    description,
    required,
    kind: 'string',
    inputType: readMcpElicitationInputType(schema),
    options: [],
    defaultValue: typeof schema.default === 'string' ? schema.default : '',
  }
}

function readMcpElicitationOptions(schema: Record<string, unknown>): McpElicitationFieldOption[] {
  const titledSource = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : []
  const titledOptions = titledSource
    .map((option) => asRecord(option))
    .map((option) => ({
      value: typeof option?.const === 'string' ? option.const : '',
      label: typeof option?.title === 'string' && option.title.trim().length > 0 ? option.title : (typeof option?.const === 'string' ? option.const : ''),
    }))
    .filter((option) => option.value.length > 0)
  if (titledOptions.length > 0) return titledOptions

  const items = asRecord(schema.items)
  if (items) {
    const nestedOptions = readMcpElicitationOptions(items)
    if (nestedOptions.length > 0) return nestedOptions
  }

  const values = Array.isArray(schema.enum) ? schema.enum.filter((entry): entry is string => typeof entry === 'string') : []
  const names = Array.isArray(schema.enumNames) ? schema.enumNames.filter((entry): entry is string => typeof entry === 'string') : []
  return values.map((value, index) => ({ value, label: names[index] || value }))
}

function readMcpElicitationInputType(schema: Record<string, unknown>): string {
  const format = typeof schema.format === 'string' ? schema.format.trim() : ''
  if (format === 'email') return 'email'
  if (format === 'uri') return 'url'
  if (format === 'date') return 'date'
  if (format === 'date-time') return 'datetime-local'
  return 'text'
}

function readMcpElicitationFieldValue(requestId: number, field: McpElicitationField): string | number | boolean | string[] {
  const saved = mcpElicitationAnswers.value[mcpElicitationAnswerKey(requestId, field.key)]
  return saved === undefined ? field.defaultValue : saved
}

function readMcpElicitationMultiValue(requestId: number, field: McpElicitationField): string[] {
  const value = readMcpElicitationFieldValue(requestId, field)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function toolQuestionKey(requestId: number, questionId: string): string {
  return `${String(requestId)}:${questionId}`
}

function readToolQuestions(request: UiServerRequest): ParsedToolQuestion[] {
  const params = asRecord(request.params)
  const questions = Array.isArray(params?.questions) ? params.questions : []
  const parsed: ParsedToolQuestion[] = []

  for (const row of questions) {
    const question = asRecord(row)
    if (!question) continue
    const id = typeof question.id === 'string' ? question.id : ''
    if (!id) continue

    const options = Array.isArray(question.options)
      ? question.options
        .map((option) => asRecord(option))
        .map((option) => ({
          label: typeof option?.label === 'string' ? option.label : '',
          description: typeof option?.description === 'string' ? option.description : '',
        }))
        .filter((option) => option.label.length > 0)
      : []

    parsed.push({
      id,
      header: typeof question.header === 'string' ? question.header : '',
      question: typeof question.question === 'string' ? question.question : '',
      isSecret: question.isSecret === true,
      isOther: question.isOther === true,
      options,
    })
  }

  return parsed
}

function readQuestionAnswer(requestId: number, questionId: string, fallback: string): string {
  const key = toolQuestionKey(requestId, questionId)
  const saved = toolQuestionAnswers.value[key]
  if (typeof saved === 'string' && saved.length > 0) return saved
  return fallback
}

function onQuestionAnswerInput(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: target.value,
  }
}

function readQuestionOptionDescription(requestId: number, question: ParsedToolQuestion): string {
  const selected = readQuestionAnswer(requestId, question.id, question.options[0]?.label || '')
  const match = question.options.find((option) => option.label === selected)
  return match?.description ?? ''
}

function readQuestionOtherAnswer(requestId: number, questionId: string): string {
  const key = toolQuestionKey(requestId, questionId)
  return toolQuestionOtherAnswers.value[key] ?? ''
}

function onQuestionAnswerChange(requestId: number, questionId: string, value: string): void {
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: value,
  }
}

function onQuestionOtherAnswerInput(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionOtherAnswers.value = {
    ...toolQuestionOtherAnswers.value,
    [key]: target.value,
  }
}

function onMcpElicitationFieldInput(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.value,
  }
}

function onMcpElicitationBooleanToggle(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.checked,
  }
}

function onMcpElicitationMultiToggle(
  requestId: number,
  field: McpElicitationField,
  optionValue: string,
  event: Event,
): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const next = new Set(readMcpElicitationMultiValue(requestId, field))
  if (target.checked) next.add(optionValue)
  else next.delete(optionValue)
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: Array.from(next),
  }
}

function onRespondApproval(requestId: number, decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel'): void {
  emit('respondServerRequest', {
    id: requestId,
    result: { decision },
  })
}

function onRespondPermissionsApproval(request: UiServerRequest, scope: 'turn' | 'session'): void {
  const params = asRecord(request.params)
  const permissions = asRecord(params?.permissions) ?? {}
  emit('respondServerRequest', {
    id: request.id,
    result: {
      permissions,
      scope,
    },
  })
}

function buildMcpElicitationContent(request: UiServerRequest): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of readMcpElicitationFields(request)) {
    const value = readMcpElicitationFieldValue(request.id, field)
    if (field.kind === 'multiEnum') {
      const arrayValue = Array.isArray(value) ? value : []
      if (arrayValue.length > 0 || field.required) content[field.key] = arrayValue
      continue
    }
    if (field.kind === 'boolean') {
      content[field.key] = Boolean(value)
      continue
    }
    if (field.kind === 'number') {
      const numberValue = typeof value === 'number' ? value : Number(String(value).trim())
      if (!Number.isNaN(numberValue)) content[field.key] = numberValue
      continue
    }
    const textValue = String(value ?? '').trim()
    if (textValue.length > 0 || field.required) content[field.key] = textValue
  }
  return content
}

function onRespondMcpElicitation(request: UiServerRequest, action: 'accept' | 'decline' | 'cancel'): void {
  const params = asRecord(request.params)
  const result: Record<string, unknown> = { action }
  if (action === 'accept' && typeof params?.mode === 'string' && params.mode === 'form') {
    result.content = buildMcpElicitationContent(request)
  }
  emit('respondServerRequest', {
    id: request.id,
    result,
  })
}

function onRespondToolRequestUserInput(request: UiServerRequest): void {
  const questions = readToolQuestions(request)
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    const selected = readQuestionAnswer(request.id, question.id, question.options[0]?.label || '')
    const other = readQuestionOtherAnswer(request.id, question.id).trim()
    const values = [selected, other].map((value) => value.trim()).filter((value) => value.length > 0)
    answers[question.id] = { answers: values }
  }

  emit('respondServerRequest', {
    id: request.id,
    result: { answers },
  })
}

function onRespondToolCallFailure(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: t('Tool call rejected from codex-web-local UI.'),
        },
      ],
    },
  })
}

function onRespondToolCallSuccess(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: true,
      contentItems: [],
    },
  })
}

function onRespondEmptyResult(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {},
  })
}

function onRejectUnknownRequest(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    error: {
      code: -32000,
      message: t('Rejected from codex-web-local UI.'),
    },
  })
}

// round-174：sr-only「Latest response」的焦点导航。
// 选择器优先序：最后一条 assistant final 块（item 级 .conversation-item-final →
// section 级 .conversation-turn-final）→ 最后一个 turn 根 li → null（保持 h4 焦点）。
function pickLatestResponseAnchor(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null
  const finalItems = container.querySelectorAll<HTMLElement>('.conversation-item-final')
  if (finalItems.length > 0) return finalItems[finalItems.length - 1]
  const finalSections = container.querySelectorAll<HTMLElement>('.conversation-turn-final')
  if (finalSections.length > 0) return finalSections[finalSections.length - 1]
  const turnRoots = container.querySelectorAll<HTMLElement>('li.conversation-turn')
  return turnRoots.length > 0 ? turnRoots[turnRoots.length - 1] : null
}

function onLatestResponseHeadingFocus(): void {
  const target = pickLatestResponseAnchor(conversationListRef.value)
  if (!target) return
  // Chromium 实测（tmp/r174-focus-exp.cjs）：聚焦态同步摘 tabindex 会把焦点打回 BODY，
  // 连下一帧摘都失焦 ⇒ 挂一次性 focusout，焦点离开该块后再恢复 tabindex 原状
  // （负值不进 Tab 序，只开放编程聚焦；原值存在则还原）。
  const prevTabindex = target.getAttribute('tabindex')
  target.setAttribute('tabindex', '-1')
  target.focus({ preventScroll: true })
  target.addEventListener(
    'focusout',
    () => {
      if (prevTabindex === null) target.removeAttribute('tabindex')
      else target.setAttribute('tabindex', prevTabindex)
    },
    { once: true },
  )
}

// 对齐桌面端（26.1013 virtualized-turn-list）：焦点落到标题后方（composer 一侧）时升 0
// （shift+Tab 反向可达），前向 Tab 按下的瞬间降回 -1（正向 Tab 流不被插入的标题打断）。
function onLatestResponseDocKeydown(event: KeyboardEvent): void {
  if (event.key === 'Tab' && !event.shiftKey && !event.defaultPrevented) {
    latestResponseHeadingTab.value = -1
  }
}

function onLatestResponseDocFocusin(): void {
  const heading = latestResponseHeadingRef.value
  const active = typeof document !== 'undefined' ? document.activeElement : null
  if (!heading || !active || active === heading) return
  if (heading.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) {
    latestResponseHeadingTab.value = 0
  }
}

// round-153（批 3a）：滚动位置的**写入**统一走「距底距离」坐标；容器贴底态即距底 0。
function setScrollDistanceFromBottom(container: HTMLElement, distancePx: number): void {
  container.scrollTop = getScrollTopForDistanceFromBottomPx(readScrollMetricsPx(container), distancePx)
}

function scrollToBottom(): void {
  const container = conversationListRef.value
  const anchor = bottomAnchorRef.value
  if (!container || !anchor) return
  // 已在底部时不再重复写入：底部锁定一次连打 6 帧，而每次写 scrollTop 都要强制一次
  // 同步布局（内容没增长时全是白做的），成本随文档规模放大（右侧 Git 面板曾把文档
  // 撑到 3.2 万个布局对象，一次读 scrollHeight 就是 ~81ms）。
  if (isAtBottom(container)) return
  // 不再调用 anchor.scrollIntoView({ block: 'end' })：
  //   · 落点在容器上等价 —— .conversation-list 是 py-0，底部锚点又是最后一个子元素
  //     （.conversation-bottom-anchor 仅 h-px），故 scrollIntoView({block:end}) 的结果
  //     就是 scrollTop = scrollHeight − clientHeight（即距底 0），与本行逐位相同；
  //   · 甩掉它的副作用 —— scrollIntoView 会**滚动祖先容器**（上一条注释记的正是它把
  //     文档撑大的后果），距底写入只动本容器。
  // 这一步也是窗口化的地基（评估 §三 必解 1）：锚点不在渲染窗口时 scrollIntoView 会
  // **静默失效**，而按布局表算出的距底距离仍然有效。
  setScrollDistanceFromBottom(container, 0)
}

function isAtBottom(container: HTMLElement): boolean {
  // 阈值仍是 16（DEFAULT_BOTTOM_THRESHOLD_PX）。语义与旧式
  // scrollHeight - (scrollTop + clientHeight) <= 16 逐位一致 —— 唯一差异是过滚时距离
  // 钳到 0，而钳零不改变布尔（负数与 0 都 ≤ 阈值），有对照扫描用例钉住。
  return isScrollAtBottomPx(readScrollMetricsPx(container))
}

function applyConversationScrollState(): void {
  const container = conversationListRef.value
  if (!container) return

  // round-153（批 3a）：跟随输出时走 enforceBottomState → scrollToBottom，落点由
  // 距底距离（0）算出，不再依赖底部锚点能否被 scrollIntoView 命中。
  if (autoFollowOutput.value) {
    enforceBottomState()
    return
  }
}

function enforceBottomState(): void {
  const container = conversationListRef.value
  if (!container) return
  scrollToBottom()
}

function shouldLockToBottom(): boolean {
  return autoFollowOutput.value
}

function runBottomLockFrame(): void {
  if (!shouldLockToBottom()) {
    bottomLockFramesLeft = 0
    bottomLockFrame = 0
    return
  }

  enforceBottomState()
  bottomLockFramesLeft -= 1
  if (bottomLockFramesLeft <= 0) {
    bottomLockFrame = 0
    return
  }
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function scheduleBottomLock(frames = 6): void {
  if (!shouldLockToBottom()) return
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  bottomLockFramesLeft = Math.max(frames, 1)
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function onPendingImageSettled(): void {
  scheduleBottomLock(3)
}

function jumpToLatest(): void {
  autoFollowOutput.value = true
  enforceBottomState()
  scheduleBottomLock(4)
}

// round-172：前置插入（载入更早消息 / cold 翻页）的滚动保位统一走「锚定元素 +
// 增量位移补偿」。原 loadMoreAbove 读「整页总高度差」——前置插入 ΔH 恰好等于插入
// 高度时精确，但 await 期间底部若同时流式增长，ΔH 会把不该补的底部增量也补进去
// ⇒ 视口跳（round-148 §二 判桌面端「按轮锚定补偿」更好的根因）；nextColdPage 此前
// 则是零补偿——一直靠浏览器原生滚动锚定隐形兜底。两路统一为本机制，并把
// .conversation-list 的原生锚定显式关掉（overflow-anchor: none，见样式表注释）：
// 保位唯一来源 = 这里，行为可预测。
//
// 与桌面端正解（26.1013 asar 取证：补偿算自新旧布局数据 + computeScrollDistanceForAnchor
// 查表，结构性免疫多次 flush）的关系：本机制是它的 DOM 读近似——锚选在**前插点下方、
// 恒渲染、对流式追加免疫**的节点上，用「增量多结算」对冲 flush 拆分；查表式方案
// （turnVirtualizer.computeScrollDistanceForAnchor）仍登记为绝对定位虚拟化时代的终局。
//
// 锚 = hot 区顶哨兵 li（批 3c `.conversation-hot-anchor`，恒渲染、h-0、顶边 =
// warm 区底界）：
//  · 在前插点**下方** ⇒ 位移 = 插入高度，且对流式追加免疫（新轮追加在它之后、
//    旧轮正文增长不动它的顶边）；
//  · keyed v-for 前插不重建既有节点 ⇒ cold/warm 窗口滑动、时间分隔栏重挂都动不了它；
//  · 无热区时（空线程边缘态）回退首个 turn 根 li。
type PrependScrollAnchor = { anchor: HTMLElement; lastTop: number }
let pendingPrependAnchor: PrependScrollAnchor | null = null

function queryPrependAnchor(container: HTMLElement): HTMLElement | null {
  return (
    container.querySelector<HTMLElement>('.conversation-hot-anchor') ??
    container.querySelector<HTMLElement>('li.conversation-item')
  )
}

// 待结算槽位：同一渲染批内多次触发（贴顶甩动时 onConversationScroll 连发
// nextColdPage，Vue 渲染批处理 ⇒ 多次捕获时 DOM 未变）只记一次锚，
// 否则多条结算链会对同一位移重复叠加。
function capturePrependScrollAnchor(container: HTMLElement): void {
  if (pendingPrependAnchor) return
  const anchor = queryPrependAnchor(container)
  if (!anchor) return
  pendingPrependAnchor = { anchor, lastTop: anchor.getBoundingClientRect().top }
}

function settlePrependScrollCompensationOnce(): void {
  const captured = pendingPrependAnchor
  const container = conversationListRef.value
  if (!captured || !container) {
    pendingPrependAnchor = null
    return
  }
  if (!captured.anchor.isConnected) {
    // 锚被换掉（极少数：补偿窗口内热区恰好清空/重建）⇒ 以当前锚重立基线，
    // 放弃本段位移（最差退化为本机制之前的旧行为）。
    const next = queryPrependAnchor(container)
    if (!next) {
      pendingPrependAnchor = null
      return
    }
    pendingPrependAnchor = { anchor: next, lastTop: next.getBoundingClientRect().top }
    return
  }
  const top = captured.anchor.getBoundingClientRect().top
  const delta = top - captured.lastTop
  if (delta !== 0) {
    container.scrollTop += delta
    // 基线必须取「写入后」的视口坐标：scrollTop += delta 会让锚的 rect 回落 delta，
    // 若把写入前的 top 存为基线，下一次结算会把这份已补的量再补一遍（round-164
    // 诊断实录：cold 翻页超补 66px = 分隔栏重挂的位移量）。
    captured.lastTop = top - delta
  }
}

function discardPrependScrollAnchor(): void {
  pendingPrependAnchor = null
}

function schedulePrependSettlement(threadIdAtStart: string): void {
  const dead = () => props.activeThreadId !== threadIdAtStart || !pendingPrependAnchor
  void nextTick().then(() => {
    if (dead()) {
      discardPrependScrollAnchor()
      return
    }
    settlePrependScrollCompensationOnce()
  })
  // 3b/3c 窗口重算走 rAF（recomputeWarmWindow 等）且 plan 落 DOM 还要再一个 flush；
  // 两个 rAF + nextTick 后必然已结算完，残余位移为 0（增量结算多余点无副作用）。
  // round-172 真机诊断：3b 窗口化把 cold 前插拆成**两次 flush**（flush1 带过期窗口
  // 计划渲染，sh 先短少后补足），一次性结算落在两 flush 之间会按中间态补错——
  // 增量多结算对 flush 拆分与 rAF 先后不敏感，每一步视口都稳定。
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      void nextTick().then(() => {
        if (dead()) {
          discardPrependScrollAnchor()
          return
        }
        settlePrependScrollCompensationOnce()
        discardPrependScrollAnchor()
      })
    })
  })
}

async function loadMoreAbove(): Promise<void> {
  const container = conversationListRef.value
  if (!container || !props.hasMorePersistedAbove || isLoadingMore.value || props.isLoadingPersistedAbove === true) return

  isLoadingMore.value = true
  const threadIdAtStart = props.activeThreadId
  capturePrependScrollAnchor(container)

  try {
    await props.loadEarlierMessages?.(threadIdAtStart)

    // Discard scroll restoration if the thread changed while we were awaiting.
    if (props.activeThreadId === threadIdAtStart) {
      await nextTick()
      schedulePrependSettlement(threadIdAtStart)
    } else {
      discardPrependScrollAnchor()
    }
  } finally {
    isLoadingMore.value = false
  }
}

defineExpose({
  jumpToLatest,
})

function bindPendingImageHandlers(): void {
  if (!shouldLockToBottom()) return
  const container = conversationListRef.value
  if (!container) return

  const images = container.querySelectorAll<HTMLImageElement>('img.message-image-preview')
  for (const image of images) {
    if (image.complete || trackedPendingImages.has(image)) continue
    trackedPendingImages.add(image)
    image.addEventListener('load', onPendingImageSettled, { once: true })
    image.addEventListener('error', onPendingImageSettled, { once: true })
  }
}

// ---------------------------------------------------------------------------
// round-164：贴底锁定的**确定性**收口。
//
// 之前的补锁只覆盖两条路：① `scheduleConversationScroll` 的 rAF 里锁 6 帧；
// ② `bindPendingImageHandlers` 给「bind 时点已在 DOM 里的 <img>」绑 load/error。
// 任何落在两者之外的增高都会漏锁 —— 晚于 bind 创建的 img（warm 窗口重渲染、
// 分支渲染等）、代码高亮/字体晚到引起的重排……round-155 实测过一次「图到达后
// 没回锁」（4 次复现未果），形态与此一致。锁底本来就该是**状态**（贴底 ⇒ 任何
// 内容增高都回到底），不该是**猜帧数**。
//
// 这里补第三条路：ResizeObserver 观察容器（视口自身变高/变矮）+ 全部直接子元素
// （内容增高 = 某个子元素的盒子变高）；MutationObserver 只盯 childList，负责把
// 新挂载的子元素补进观察集。两者都只在 shouldLockToBottom() 时才真正回锁。
// 图片 load/error 快路径与 6 帧锁照旧保留（它们先于 RO 触发，少等一帧）。
//
// ponytail: 每次 childList 变更都全量重扫子元素（observe 已观察的元素是 no-op）。
// 当前 DOM 规模被批 3b 压在 ~40 li，扫描可忽略；若将来子元素数量级上到数千，
// 应换成增量 diff（记录已观察集合）。上限 = 每个变更批一次 O(children)。
// ---------------------------------------------------------------------------
let contentResizeObserver: ResizeObserver | null = null
let contentMutationObserver: MutationObserver | null = null

function syncObservedContent(): void {
  const container = conversationListRef.value
  if (!container || !contentResizeObserver) return
  for (const child of Array.from(container.children)) {
    contentResizeObserver.observe(child)
  }
}

function onContentGrowth(): void {
  if (shouldLockToBottom()) scheduleBottomLock(2)
}

/** 批 3c：RO 回调 —— 先做 hot 块测量（缓存更新），再走锁底。 */
function onContentResize(entries: ResizeObserverEntry[]): void {
  const keys: string[] = []
  for (const entry of entries) {
    const target = entry.target as HTMLElement
    // 已脱离文档的元素不再携带有效几何（移除时可能收到终末事件）——忽略，
    // 否则会拿「不在 DOM」当「高度失效」误删缓存，引发窗口化↔全量振荡。
    if (!target.isConnected) continue
    if (target === conversationListRef.value) {
      // 容器自身（宽度）变化 ⇒ 全部缓存失效（高度随排版宽度变）。
      if (hotHeightCache.value.size > 0) {
        hotHeightCache.value = new Map()
        scheduleHotMeasure(hotBlockSpecs.value.map((spec) => spec.key))
      }
      continue
    }
    const key = target.dataset.hotBlock ?? target.dataset.turnKey
    if (key) keys.push(key)
  }
  if (keys.length > 0) scheduleHotMeasure(keys)
  onContentGrowth()
}

function bindContentGrowthObserver(): void {
  if (contentResizeObserver || contentMutationObserver) return
  if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return
  const container = conversationListRef.value
  if (!container) return

  contentResizeObserver = new ResizeObserver(onContentResize)
  contentResizeObserver.observe(container)
  syncObservedContent()

  contentMutationObserver = new MutationObserver(() => {
    syncObservedContent()
    onContentGrowth()
  })
  contentMutationObserver.observe(container, { childList: true })
}

function unbindContentGrowthObserver(): void {
  contentResizeObserver?.disconnect()
  contentResizeObserver = null
  contentMutationObserver?.disconnect()
  contentMutationObserver = null
}

async function scheduleConversationScroll(): Promise<void> {
  if (conversationScrollPromise) return conversationScrollPromise

  conversationScrollPromise = nextTick().then(() => new Promise<void>((resolve) => {
    if (conversationScrollFrame) {
      cancelAnimationFrame(conversationScrollFrame)
    }
    conversationScrollFrame = requestAnimationFrame(() => {
      conversationScrollFrame = 0
      conversationScrollPromise = null
      applyConversationScrollState()
      recomputeWarmWindow()
      bindPendingImageHandlers()
      scheduleBottomLock()
      resolve()
    })
  }))

  return conversationScrollPromise
}

watch(
  () => props.messages,
  async (next) => {
    if (props.isLoading) return

    const commandIds = new Set(
      next
        .filter((message) => message.messageType === 'commandExecution' && message.commandExecution)
        .map((message) => message.id),
    )
    pruneCommandIdSets(commandIds)
    pruneFileChangeSummaryIds()

    await scheduleConversationScroll()
    // round-173：消息首帧到达后按存档距底读数立滚动位（恢复挂起时）。
    scheduleThreadScrollStateRestore()
  },
)

watch(
  () => props.messages.some((message) => message.text.includes('```')),
  (hasCodeBlocks) => {
    if (!hasCodeBlocks || hasHighlightLoaded()) return
    void ensureHighlightJsLoaded()
  },
  { immediate: true },
)

watch(
  () => props.pendingRequests,
  async () => {
    if (props.isLoading) return
    await scheduleConversationScroll()
  },
  { deep: true },
)

watch(
  () => props.liveOverlay,
  async (overlay) => {
    if (!overlay) return
    if (!autoFollowOutput.value) return
    await nextTick()
    enforceBottomState()
    scheduleBottomLock(8)
  },
  { deep: true },
)

watch(
  () => props.isLoading,
  async () => {
    await scheduleConversationScroll()
  },
)

// round-173：切走线程时冲刷保存**上一个**线程的滚动状态。sync flush ⇒ props 已变
// 而 DOM 尚未更新、warmLayerState 未重建 ⇒ 容器度量与 warm 层都还属于旧线程，
// captureThreadScrollStateSnapshot 的守卫（activeThreadId === 旧 id？不 —— 显式传旧 id，
// 且 sessionKey === 旧 id 成立）恰好在这个窗口内全部成立。
watch(
  () => props.activeThreadId,
  (_next, prev) => {
    if (prev && prev !== props.activeThreadId) saveThreadScrollStateNow(prev)
  },
  { flush: 'sync' },
)

// round-173：线程滚动状态初始化（存档恢复 / 常规重建）。挂载与线程切换共用 ——
// 首次挂载时 activeThreadId watcher 不触发（无变化），重载页面必须走 onMounted。
function initializeThreadScrollState(): void {
  autoFollowOutput.value = true
  if (threadScrollStateRestoreFrame) {
    cancelAnimationFrame(threadScrollStateRestoreFrame)
    threadScrollStateRestoreFrame = 0
  }
  threadScrollStateRestoreFramesLeft = 0
  pendingScrollRestorePx.value = null
  let restoredWarmState: WarmLayerState | null = null
  const savedEntry = loadThreadScrollStateMap()[props.activeThreadId]
  if (savedEntry) {
    restoredWarmState = {
      sessionKey: props.activeThreadId,
      expandedWarmTurns: new Set(savedEntry.expandedWarmTurns),
      coldPage: savedEntry.coldPage,
    }
    // 高度种子：只影响窗口边界选取（未测块强制入窗、RO 重测真实值），脏种子无害。
    if (hotHeightCache.value.size === 0 && Object.keys(savedEntry.hotHeights).length > 0) {
      hotHeightCache.value = new Map(Object.entries(savedEntry.hotHeights))
    }
    // 离开时不在贴底态 ⇒ 关 autoFollow，按距底读数恢复阅读位；贴底态保持跟随
    // （与旧行为一致，流式输出的线程也自然落到最新）。
    if (savedEntry.distanceFromBottomPx > DEFAULT_BOTTOM_THRESHOLD_PX) {
      pendingScrollRestorePx.value = savedEntry.distanceFromBottomPx
      autoFollowOutput.value = false
    }
  }
  warmLayerState.value = restoredWarmState ?? createWarmLayerState(props.activeThreadId)
}

watch(
  () => props.activeThreadId,
  async () => {
    modalImageUrl.value = ''
    isLoadingMore.value = false
    resetFileChangeActions()
    initializeThreadScrollState()
    await scheduleConversationScroll()
    scheduleThreadScrollStateRestore()
  },
  { flush: 'post' },
)

// round-127：挂载期的滚动初始化。此前本组件没有 onMounted，五个滚动相关 watcher
// （messages / pendingRequests / liveOverlay / isLoading / activeThreadId）也都没有
// immediate ⇒ 只要发生一次「重挂」而 activeThreadId **没变**（路由切到非线程视图再切回、
// 外层分支切换等），就一个 watcher 都不会触发，新挂载的 `<ul class="conversation-list">`
// 停在浏览器默认 scrollTop = 0 ——「列表跑到 TOP 」。实测（同一 harness）：
// `#/` / `#/directory` / `#/settings` / `#/automations` 四个入口切走再切回同一线程，
// `.conversation-root` 各摘挂 1 次、scrollTop **438 → 0**。
// 这里补一次与「切换线程」同口径的初始化（autoFollowOutput 本身就是初始值 true，
// 故只需结算一次滚动），使任何重挂都落到最新内容；首次打开线程时该路径与
// activeThreadId watcher 幂等。
onMounted(() => {
  bindContentGrowthObserver()
  // round-173：挂载期恢复（重载时 activeThreadId watcher 不触发，须走同款初始化）。
  initializeThreadScrollState()
  void scheduleConversationScroll()
  scheduleThreadScrollStateRestore()
  window.addEventListener('pagehide', onPageHideFlushScrollState)
  window.addEventListener('visibilitychange', onPageHideFlushScrollState)
})

// round-174：第二个 onMounted/onBeforeUnmount 对——ui-contract 钉住第一个 onMounted 的
// 240 字符窗口（须含 scheduleConversationScroll），注册语句不得再挤进那个窗口。
onMounted(() => {
  document.addEventListener('keydown', onLatestResponseDocKeydown)
  document.addEventListener('focusin', onLatestResponseDocFocusin)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onLatestResponseDocKeydown)
  document.removeEventListener('focusin', onLatestResponseDocFocusin)
})

function onConversationScroll(): void {
  const container = conversationListRef.value
  if (!container || props.isLoading) return
  autoFollowOutput.value = isAtBottom(container)
  scheduleWarmWindowRecompute()
  // round-173：阅读位存档（节流；isLoading 与恢复未落位时 capture 守卫会拒存）。
  scheduleThreadScrollStateSave()
  if (container.scrollTop < LOAD_MORE_SCROLL_THRESHOLD_PX && !isLoadingMore.value) {
    if (hasColdTurns.value) {
      nextColdPage()
    } else if (props.hasMorePersistedAbove === true) {
      void loadMoreAbove()
    }
  }
}

const VIDEO_MEDIA_EXTENSIONS = /\.(mp4|m4v|webm|mov|mkv|ogv|ogg|mpeg|avi)$/iu

function isVideoMediaUrl(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('data:video/')) return true
  try {
    const url = new URL(trimmed, window.location.href)
    if (VIDEO_MEDIA_EXTENSIONS.test(url.pathname)) return true
    if (url.pathname === '/codex-local-image') {
      return VIDEO_MEDIA_EXTENSIONS.test(url.searchParams.get('path') ?? '')
    }
    return false
  } catch {
    return VIDEO_MEDIA_EXTENSIONS.test(trimmed)
  }
}

onBeforeUnmount(() => {
  clearRenderCaches()
  if (hotMeasureFrame) {
    cancelAnimationFrame(hotMeasureFrame)
    hotMeasureFrame = 0
  }
  hotMeasurePendingKeys = null
  if (conversationScrollFrame) {
    cancelAnimationFrame(conversationScrollFrame)
    conversationScrollFrame = 0
  }
  if (warmWindowFrame) {
    cancelAnimationFrame(warmWindowFrame)
    warmWindowFrame = 0
  }
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  discardPrependScrollAnchor()
  unbindContentGrowthObserver()
  // round-173：卸载前冲刷保存 + 摘掉页隐藏监听 + 清恢复帧。
  window.removeEventListener('pagehide', onPageHideFlushScrollState)
  window.removeEventListener('visibilitychange', onPageHideFlushScrollState)
  if (threadScrollStateSaveFrame) {
    cancelAnimationFrame(threadScrollStateSaveFrame)
    threadScrollStateSaveFrame = 0
  }
  if (threadScrollStateSaveTimer) {
    clearTimeout(threadScrollStateSaveTimer)
    threadScrollStateSaveTimer = null
  }
  if (threadScrollStateRestoreFrame) {
    cancelAnimationFrame(threadScrollStateRestoreFrame)
    threadScrollStateRestoreFrame = 0
  }
  saveThreadScrollStateNow()
})
</script>

<style scoped>
@reference "../../style.css";

.conversation-root {
  @apply relative h-full min-h-0 min-w-0 p-0 flex flex-col overflow-y-hidden overflow-x-hidden bg-transparent border-none rounded-none;
}

.conversation-loading {
  @apply m-0 px-6 text-ui text-ink-3;
}

.conversation-loading-slow {
  @apply mt-1 text-xs text-ink-3;
}

.conversation-switching-bar {
  @apply pointer-events-none absolute top-0 left-0 right-0 z-10 px-3 py-1 text-center text-xs text-ink-3
         bg-s1/85 backdrop-blur-sm;
}

.conversation-empty {
  @apply m-0 px-6 text-ui text-ink-3;
}

.conversation-list {
  @apply h-full min-h-0 list-none m-0 px-2 sm:px-6 py-0 overflow-y-auto overflow-x-visible flex flex-col gap-2 sm:gap-3;
  /* round-172：显式接管滚动锚定（桌面端 26.1013 同款前提，reply-chain-transcript /
     thread-scroll-container 均为 overflow-anchor:none）。此前前置插入的保位一半靠
     浏览器原生锚定隐形兜底（cold 翻页此前零显式补偿），一半靠整页差补偿；原生锚定
     与自有补偿并存有双重补偿风险且不可预测。关闭后保位唯一来源 =
     capturePrependScrollAnchor 的锚定元素补偿。 */
  overflow-anchor: none;
}

.conversation-load-more {
  @apply flex justify-center py-3 m-0;
}

/* 批 3b（round-163）：窗底占位 li —— 显式高度补回被跳过的折叠块，无内容。
   shrink-0 是必须的：列表是 flex-col + 溢出滚动，空 li 的 min-content 为 0，
   不禁收缩会被 flex 压成 0 高（实测 round-163 验证 S3）。 */
.conversation-warm-spacer-bottom {
  @apply m-0 p-0 shrink-0;
}

.load-more-button {
  @apply px-4 py-1.5 text-xs rounded-full border border-line-2
         text-ink-3 bg-transparent
         hover:bg-s1
         disabled:opacity-40 disabled:cursor-not-allowed
         transition-colors cursor-pointer;
}

.conversation-item {
  @apply m-0 w-full min-w-0 flex;
}

.conversation-item-process {
  @apply py-0.5;
}

.conversation-item-process .message-row,
.conversation-item-plan .message-row {
  @apply border-l-0 pl-0;
}

.conversation-item-process .message-row {
  @apply opacity-90;
}

.conversation-item-process[data-role='assistant'] .message-text,
.conversation-item-process[data-role='assistant'] .message-list,
.conversation-item-process[data-role='assistant'] .message-list-item-text,
.conversation-item-process[data-role='assistant'] .message-blockquote {
  @apply text-ui leading-6 text-ink-3;
}

.conversation-item-process[data-role='assistant'] .message-heading {
  @apply text-body text-ink-2;
}

.conversation-item-final {
  @apply pt-2;
}

.message-row-final .message-text-flow {
  @apply gap-2.5;
}

.conversation-item-request .message-card[data-role='user'] {
  @apply rounded-lg border border-line-1 bg-s1 px-4 py-3 shadow-none;
}

:root.dark .conversation-item-request .message-card[data-role='user'] {
  @apply border-line-2 bg-s2;
}

:root.dark .conversation-item-plan .message-row {
  @apply border-line-2;
}

.thread-plan-record {
  @apply w-full max-w-[min(var(--chat-card-max,76ch),100%)] border-l-2 border-line-2 py-1 pl-3 text-xs leading-5 text-ink-3;
}

.thread-plan-record-header {
  @apply font-medium text-ink-2;
}

.thread-plan-record-explanation {
  @apply m-0 mt-1 whitespace-pre-wrap break-words;
}

.thread-plan-record-steps {
  @apply m-0 mt-1.5 flex list-none flex-col gap-1 p-0;
}

.thread-plan-record-steps li {
  @apply flex items-start gap-1.5 break-words;
}

.thread-plan-record-marker {
  @apply shrink-0 font-mono text-micro text-ink-3;
}

.thread-plan-record-steps li[data-status='completed'] .thread-plan-record-marker {
  @apply text-ok;
}

.thread-plan-record-steps li[data-status='inProgress'] .thread-plan-record-marker {
  @apply text-live;
}

:root.dark .thread-plan-record {
  @apply border-line-2 text-ink-4;
}

:root.dark .thread-plan-record-header {
  @apply text-ink-2;
}

:root.dark .thread-plan-record-marker {
  @apply text-ink-4;
}

.conversation-item-overlay {
  @apply justify-center;
}

.message-row {
  @apply relative w-full min-w-0 max-w-[min(var(--chat-column-max,45rem),100%)] mx-auto flex;
}

.message-row[data-role='user'] {
  @apply justify-end;
}

.message-row[data-role='assistant'],
.message-row[data-role='system'] {
  @apply justify-start;
}

.thread-compaction-row {
  @apply justify-center py-1.5;
}

.thread-compaction-inline {
  @apply inline-flex items-center gap-1.5 rounded-full border border-line-1 bg-s0 px-3 py-1 text-micro text-ink-3;
}

.thread-compaction-inline--done {
  @apply border-ok/30 bg-ok/10 text-ok;
}

.thread-compaction-spinner {
  @apply inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-line-2 border-t-line-5;
}

:root.dark .thread-compaction-inline {
  @apply border-line-2 bg-s2 text-ink-4;
}


:root.dark .thread-compaction-spinner {
  @apply border-line-3 border-t-line-5;
}

/* round-140：代理注记（多代理 sendInput 投递 / 子代理回报 / 环境注入）。
   服务端把这类条目写成 userMessage，此前渲染成右侧用户气泡；这里改成居左、
   弱化、带来源标签的注记，与用户自己的提问明确区分。 */
.thread-agent-note-row {
  @apply justify-start;
}

.thread-agent-note {
  @apply m-0 w-full rounded-md border border-line-1 bg-s1/60 px-3 py-2 text-ui text-ink-3;
}

.thread-agent-note-header {
  @apply mb-1 text-micro font-medium tracking-normal text-ink-3;
}

.thread-agent-note-body {
  @apply whitespace-pre-wrap break-words;
}

.thread-agent-note-body > :first-child {
  @apply mt-0;
}

.thread-agent-note-body > :last-child {
  @apply mb-0;
}

:root.dark .thread-agent-note {
  @apply border-line-2 bg-s2/60 text-ink-4;
}

:root.dark .thread-agent-note-header {
  @apply text-ink-4;
}

.conversation-bottom-anchor {
  @apply h-px;
}

/* 批 3c：hot 区顶哨兵（0 高，只贡献 flex gap；顶边 = warm 区底界锚）。 */
.conversation-hot-anchor {
  @apply h-0;
}

/* 批 3c：hot 窗占位 li —— 必须 shrink-0：flex-col 滚动容器里，flex 收缩会把
   高于 min-content 的占位 li 压回 0 高（round-163 warm spacer 同坑，实测复踩）。 */
.conversation-hot-spacer-top,
.conversation-hot-spacer-bottom {
  @apply shrink-0;
}

.jump-to-latest-button {
  @apply absolute left-1/2 bottom-4 z-20 inline-flex h-11 w-11 -translate-x-1/2 items-center justify-center rounded-full border border-line-2 bg-s2/96 text-ink-2 shadow-lg shadow-ink-1/10 transition hover:-translate-x-1/2 hover:-translate-y-0.5 hover:bg-s2 hover:text-ink-1;
}

.jump-to-latest-icon {
  transform: rotate(180deg);
}

.message-stack {
  @apply flex flex-col w-full min-w-0;
}

.request-card {
  @apply w-full max-w-[min(var(--chat-column-max,45rem),100%)] rounded-xl border border-live bg-live px-4 py-3 flex flex-col gap-2;
}

.request-title {
  @apply m-0 text-ui leading-5 font-semibold text-live;
}

.request-meta {
  @apply m-0 text-xs leading-4 text-live;
}

.request-reason {
  @apply m-0 text-ui leading-5 text-live whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.request-actions {
  @apply flex flex-wrap gap-2;
}

.request-button {
  @apply rounded-md border border-live/40 bg-s2 px-3 py-1.5 text-xs text-live hover:bg-live/15 transition;
}

.request-button-primary {
  @apply border-live bg-live text-ink-inv hover:bg-live;
}

.request-user-input {
  @apply flex flex-col gap-3;
}

.request-question {
  @apply flex flex-col gap-1;
}

.request-question-title {
  @apply m-0 text-ui leading-5 font-medium text-live;
}

.request-question-text {
  @apply m-0 text-xs leading-4 text-live;
}

.request-question-option-description {
  @apply m-0 text-xs leading-4 text-live;
}

.request-link {
  @apply inline-flex w-fit rounded-md border border-live/40 bg-s2 px-3 py-1.5 text-xs text-live hover:bg-live/15 transition;
}

.request-select {
  @apply h-8 rounded-md border border-live bg-s2 px-2 text-ui text-live;
}

.request-input {
  @apply h-8 rounded-md border border-live bg-s2 px-2 text-ui text-live placeholder:text-live;
}

.request-checkbox-list {
  @apply flex flex-col gap-1.5;
}

.request-checkbox-row {
  @apply flex items-center gap-2 text-ui text-live;
}

.turn-error-feedback {
  @apply mt-3 inline-flex w-fit rounded-full border border-alert/30 bg-s2 px-2.5 py-1 text-xs font-semibold leading-none text-alert transition hover:bg-alert/10 focus:outline-none focus:ring-2 focus:ring-alert;
}

/* 批 4（round-169）：内联消息编辑框（编辑入口升级：确认框+回填草稿 → 原地编辑+保存即重发）。
   位置固定在 MessageToolbar 之下、消息 article 内，宽度与气泡列对齐。 */
.message-inline-editor {
  @apply mt-1.5 flex w-full max-w-full flex-col gap-1.5;
}

/* r187：原地编辑——编辑器渲染在 .message-card（用户气泡）内部，取代消息正文。
   文本域融进气泡：去掉自带底色/内边距的突兀感，宽度撑满气泡内容区。 */
.message-inline-editor-inplace {
  @apply mt-0;
}

.message-inline-editor-inplace .message-inline-editor-textarea {
  @apply bg-transparent px-0 py-0;
  min-height: 88px;
}

.message-inline-editor-inplace .message-inline-editor-note {
  @apply mt-0;
}

.message-inline-editor-textarea {
  @apply w-full resize-y rounded-lg border border-s3 bg-s1 px-2.5 py-2 text-body leading-relaxed text-ink-1 placeholder:text-ink-3 focus:border-line-3 focus:outline-none focus:ring-2 focus:ring-line-focus;
  min-height: 72px;
}

.message-inline-editor-actions {
  @apply flex items-center justify-end gap-1.5;
}

.message-inline-editor-button {
  @apply rounded-full border border-s3 px-2.5 py-1 text-micro font-medium leading-none text-ink-2 transition hover:bg-s1 hover:text-ink-1 focus:outline-none focus:ring-2 focus:ring-line-focus;
}

.message-inline-editor-primary {
  @apply border-transparent bg-s-inv text-ink-inv shadow-sm hover:bg-s-inv-soft hover:text-ink-inv;
}

/* round-184：保存进行态——真实回退可能数秒，按钮必须显式「进行中」，否则观感是没反应。 */
.message-inline-editor-button:disabled {
  @apply cursor-progress opacity-60;
}

/* round-184：保存失败的原因就地展示（此前只写进无渲染位的 error，用户完全看不见）。 */
.message-inline-editor-error {
  @apply rounded-md bg-alert/10 px-2.5 py-1.5 text-micro leading-snug text-alert;
}

.message-inline-editor-note {
  @apply text-nano leading-snug text-ink-3 select-none;
}

.message-body {
  @apply flex flex-col min-w-0 max-w-full;
  width: fit-content;
  /* round-27：把宽度上限从 .message-card 上移到 .message-body，卡片随 body 撑满，
     修复「card 比 body 窄」（此前 body=fit-content 无上限、card 被 76ch 截断，
     图片/长附件把 body 撑宽后卡片仍窄一截）。 */
  max-width: min(var(--chat-card-max, 76ch), 100%);
}

.message-body[data-role='user'] {
  @apply ml-auto items-end;
  align-self: flex-end;
  /* 用户气泡维持 560px 上限（76ch 上限对气泡过宽） */
  max-width: min(560px, 100%);
}

.message-image-list {
  @apply list-none m-0 mb-2 p-0 flex flex-wrap gap-2;
}

.message-image-list[data-role='user'] {
  @apply ml-auto justify-end;
}

.message-generated-image-list {
  @apply gap-3;
}

.message-image-item {
  @apply m-0;
}

.message-image-button {
  @apply block rounded-xl overflow-hidden border border-line-2 bg-s2 p-0 transition hover:border-line-3;
}

.message-image-preview {
  @apply block w-16 h-16 object-cover;
}

.message-video-preview {
  @apply object-contain;
}

.message-video-preview.message-generated-image-preview {
  @apply w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)];
}

.message-generated-image-preview {
  @apply w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-s2;
}

.message-file-attachments {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-skill-attachments {
  @apply mb-2 flex flex-wrap justify-end gap-1.5;
}

.message-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-line-1 bg-s0 px-2 py-0.5 text-xs text-ink-2;
}

.message-skill-chip {
  @apply inline-flex max-w-full items-center gap-1.5 rounded-md border border-ok/30 bg-ok/10 px-2 py-0.5 text-xs text-ok no-underline transition hover:border-ok/30 hover:bg-ok/10 hover:text-ok;
}

.message-skill-chip-prefix {
  @apply shrink-0 font-medium text-ok;
}

.message-skill-chip-name {
  @apply min-w-0 max-w-48 truncate font-mono;
}

.message-file-chip-icon {
  @apply text-nano leading-none;
}

.message-file-chip-name {
  @apply truncate max-w-48 font-mono;
}

/* round-137：attachment-only（fileId）图片的占位——虚线边示意「内容取不到」，
   与可点击的普通附件 chip 区分。仅用既有 token，无裸色板。 */
.message-image-attachment-chip {
  @apply border-dashed text-ink-3;
}

/* round-138：audio / localAudio 的播放器与 mention 的可见面。此前这两类落进
   rawBlocks 而无渲染分支 ⇒ 静默消失。仅用既有 token，无裸色板。 */
.message-audio-attachments {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-audio-player {
  @apply h-8 max-w-full;
}

.message-mention-chip {
  @apply gap-0;
}

.message-card {
  /* round-27：宽度随 .message-body 撑满（上限已上移到 body） */
  @apply px-0 py-0 bg-transparent border-none rounded-none;
  width: 100%;
}

.message-text-flow {
  @apply flex flex-col gap-2;
}

.message-text {
  /* round-23 字体规范：正文 14px / #171717 */
  @apply m-0 text-body leading-relaxed whitespace-pre-wrap break-words;
  color: #171717;
  overflow-wrap: anywhere;
}

/* round-95: markdown headings get a real ladder (20/18/16/14px on the standard
   Tailwind steps - no new arbitrary text-[Npx]). All levels are ink-1; h5/h6
   shrink and gain tracking instead of colour so hierarchy never leans on hue. */
.message-heading {
  @apply m-0 font-semibold leading-snug text-ink-1;
}

.message-heading-h1 {
  @apply text-xl leading-tight;
}

.message-heading-h2 {
  @apply text-lg leading-tight;
}

.message-heading-h3 {
  @apply text-base leading-snug;
}

.message-heading-h4 {
  @apply text-sm leading-snug;
}

.message-heading-h5 {
  @apply text-sm leading-snug tracking-[0.02em];
}

.message-heading-h6 {
  @apply text-sm leading-snug tracking-[0.04em];
}

.message-blockquote {
  @apply m-0 border-l-4 border-line-2 pl-4 py-1 text-body leading-relaxed whitespace-pre-wrap break-words text-ink-2 bg-s0/70 rounded-r-lg;
  overflow-wrap: anywhere;
}

.message-list {
  /* round-23 字体规范：列表正文 #171717 */
  @apply m-0 pl-5 text-body leading-relaxed flex flex-col gap-1.5;
  color: #171717;
}

.message-list-unordered {
  @apply list-disc;
}

.message-list-ordered {
  @apply list-decimal;
}

.message-list-item {
  @apply pl-1;
}

.message-list-item-content {
  @apply flex flex-col gap-1.5;
}

.message-list-item-text {
  @apply whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.message-list-item-paragraph + .message-list-item-paragraph {
  @apply mt-2;
}

.message-task-list {
  @apply list-none pl-0;
}

.message-task-item {
  @apply flex items-start gap-2;
}

.message-task-checkbox {
  @apply mt-0.5 text-body leading-none text-ink-3 select-none;
}

.message-table-wrap {
  @apply w-full overflow-x-auto;
}

.message-table {
  @apply min-w-full border-separate border-spacing-0 overflow-hidden rounded-xl border border-line-1 bg-s2 text-body text-ink-2;
}

.message-table-head-cell,
.message-table-cell {
  @apply border-b border-l border-line-1 px-3 py-2 align-top whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.message-table-head-cell:first-child,
.message-table-cell:first-child {
  @apply border-l-0;
}

.message-table-head-cell {
  @apply bg-s1 font-semibold text-ink-1;
}

.message-table-body-row:last-child .message-table-cell {
  @apply border-b-0;
}

.message-bold-text {
  /* round-23 字体规范：加粗 #17181a（与标题同色） */
  @apply font-semibold;
  color: #17181a;
}

.message-italic-text {
  @apply italic;
}

.message-strikethrough-text {
  @apply line-through text-ink-3;
}

.message-markdown-image {
  @apply w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-s2;
}

.message-inline-code {
  @apply bg-transparent p-0 font-sans text-[1em] font-semibold text-inherit;
  line-height: inherit;
}

/* round-94: mockup's code floor — the block follows the theme tokens (s2 surface,
   hairline line-1 border, 14px radius) instead of always being dark, with a bar
   (language left, copy right) on an s1 strip and code in ink-2. */
.message-code-block {
  @apply overflow-hidden rounded-[14px] border border-line-1 bg-s2;
}

.message-code-bar {
  @apply flex items-center gap-2 border-b border-line-1 bg-s1 px-3 py-2;
}

.message-code-language {
  @apply mr-auto font-mono text-micro uppercase tracking-[0.08em] text-ink-3;
}

.message-code-copy {
  @apply ml-auto shrink-0 cursor-pointer font-mono text-micro text-ink-3 transition hover:text-ink-1;
}

.message-code-copy[data-copied] {
  @apply text-ok;
}

.message-code-pre {
  @apply m-0 overflow-x-auto px-3.5 py-3 text-ui leading-[1.65] font-mono text-ink-2 whitespace-pre;
}

.message-code-pre :deep(.hljs) {
  @apply block bg-transparent p-0 text-inherit;
}

.message-file-link {
  @apply text-body leading-relaxed text-ink-1 no-underline hover:text-ink-1 hover:underline underline-offset-2;
}

.message-divider {
  @apply m-0 border-0 h-px bg-line-2/80;
}

.message-stack[data-role='user'] {
  @apply items-end;
}

.message-stack[data-role='assistant'],
.message-stack[data-role='system'] {
  @apply items-start;
}

.message-card[data-role='user'] {
  @apply rounded-2xl bg-line-1 px-4 py-3 max-w-[min(560px,100%)];
  width: 100%;
  margin-left: auto;
  align-self: flex-end;
}

.automation-message-label {
  @apply mb-2 flex flex-wrap items-center gap-2 text-micro font-semibold uppercase tracking-[0.12em] text-ink-3;
}

.automation-message-label code {
  @apply rounded-full bg-s2/70 px-2 py-0.5 text-nano normal-case tracking-normal text-ink-3;
}

.message-card[data-role='assistant'],
.message-card[data-role='system'] {
  @apply px-0 py-0 bg-transparent border-none rounded-none;
}

.conversation-item[data-message-type='worked'] .message-stack,
.conversation-item[data-message-type='worked'] .message-body,
.conversation-item[data-message-type='worked'] .message-card {
  @apply w-full max-w-full;
}

.work-summary-wrap {
  @apply w-full flex flex-col gap-0;
}

.work-summary-text {
  /* round-23 字体规范：正文 #171717 */
  @apply m-0 text-body leading-relaxed font-normal;
  color: #171717;
}

.image-modal-backdrop {
  @apply fixed inset-0 z-50 bg-black/40 p-6 flex items-center justify-center;
}

.image-modal-content {
  @apply relative max-w-[min(92vw,1100px)] max-h-[92vh];
}

.image-modal-close {
  @apply absolute top-2 right-2 z-10 w-10 h-10 rounded-full bg-s2/90 text-ink-1 border border-line-2 flex items-center justify-center;
}

.image-modal-image {
  @apply block max-w-full max-h-[90vh] rounded-2xl shadow-2xl bg-s2;
}

.icon-svg {
  @apply w-5 h-5;
}
</style>
