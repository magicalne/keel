package dev.keel.app.data

import dev.keel.app.protocol.AgentRuntimeInfoDto
import dev.keel.app.protocol.ApprovalRequestDto
import dev.keel.app.protocol.BoardEntryDto
import dev.keel.app.protocol.ChatEntryDto
import dev.keel.app.protocol.DiffFileEntryDto
import dev.keel.app.protocol.FeedEventDto
import dev.keel.app.protocol.ModelInfoDto
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.protocol.ServerProjectionEventDto
import dev.keel.app.protocol.SessionRecordDto
import dev.keel.app.protocol.StateSnapshotDto
import dev.keel.app.protocol.TaskCardProjectionDto
import dev.keel.app.protocol.TaskRecordDto

data class DiffResultState(
  val sessionId: String,
  val summary: String,
  val files: List<DiffFileEntryDto>,
)

enum class LinkStatus {
  DISCONNECTED,
  CONNECTING,
  CONNECTED,
  ERROR,
}

data class KeelUiState(
  val linkStatus: LinkStatus = LinkStatus.DISCONNECTED,
  val linkError: String? = null,
  val profileId: String = "personal-ade",
  val machine: String = "LAN",
  val voiceReady: Boolean = false,
  val voiceTarget: String = "meta",
  val lastReturnedNote: String? = null,
  val workspaceDir: String? = null,
  val repos: List<RepoRecordDto> = emptyList(),
  val activeSessionId: String = "meta",
  val sessions: List<SessionRecordDto> = emptyList(),
  val models: List<ModelInfoDto> = emptyList(),
  val agents: List<AgentRuntimeInfoDto> = emptyList(),
  val defaultAgent: String = "pi",
  val defaultModel: String = "",
  val defaultThinkingLevel: String = "off",
  val defaultMode: String = "accept-edits",
  val ttsMuted: Boolean = false,
  val ttsProvider: String = "auto",
  val activeDiff: DiffResultState? = null,
  val lastShipResult: ServerProjectionEventDto.ShipResult? = null,
  val agentState: String = "idle",
  val statusText: String = "",
  val tasks: Map<String, TaskRecordDto> = emptyMap(),
  val boardEntries: List<BoardEntryDto> = emptyList(),
  val approvals: Map<String, ApprovalRequestDto> = emptyMap(),
  val chat: List<ChatEntryDto> = emptyList(),
  val feedEvents: List<FeedEventDto> = emptyList(),
  val streamingDeltas: Map<String, String> = emptyMap(),
  val inspectedTask: TaskCardProjectionDto? = null,
  val lastNotice: String? = null,
) {
  val activeTaskCount: Int
    get() = tasks.values.count {
      it.status != "done" && it.status != "failed" && it.status != "cancelled"
    }

  val pendingApprovals: List<ApprovalRequestDto>
    get() = approvals.values.filter { it.status == "pending" }.sortedBy { it.createdAt }

  val activeRepo: RepoRecordDto?
    get() = repos.firstOrNull { it.active }

  val activeSession: SessionRecordDto?
    get() = sessions.firstOrNull { it.id == activeSessionId }

  val totalUnreadChats: Int
    get() = sessions
      .filter { it.id != activeSessionId }
      .sumOf { (it.unreadCount ?: 0).coerceAtLeast(0) }

  fun repoBotSession(repoId: String): SessionRecordDto? =
    sessions.firstOrNull { it.id == "bot-$repoId" }

  fun worktreeSessionsForRepo(repoId: String): List<SessionRecordDto> =
    sessions
      .filter { it.repoId == repoId && it.id != "meta" && it.id != "bot-$repoId" }
      .sortedByDescending { it.updatedAt }
}

/**
 * Pure state reducer — guarantees snapshot reconciliation produces zero
 * duplicate chat entries, tasks, or stale approvals across daemon restarts.
 */
object KeelStateReducer {
  fun applySnapshot(prev: KeelUiState, snapshot: StateSnapshotDto): KeelUiState {
    val dedupedChat = LinkedHashMap<String, ChatEntryDto>()
    for (entry in snapshot.chat) {
      dedupedChat[entry.id] = entry
    }
    return prev.copy(
      profileId = snapshot.profileId,
      agentState = snapshot.agentState,
      statusText = snapshot.statusText,
      voiceReady = snapshot.voiceReady ?: prev.voiceReady,
      voiceTarget = snapshot.voiceTarget ?: prev.voiceTarget,
      lastReturnedNote = snapshot.lastReturnedNote,
      workspaceDir = snapshot.workspaceDir ?: prev.workspaceDir,
      repos = snapshot.repos.distinctBy { it.id },
      activeSessionId = snapshot.activeSessionId ?: prev.activeSessionId,
      sessions = if (snapshot.sessions.isNotEmpty()) snapshot.sessions.distinctBy { it.id } else prev.sessions,
      models = if (snapshot.models.isNotEmpty()) snapshot.models else prev.models,
      agents = if (snapshot.agents.isNotEmpty()) snapshot.agents else prev.agents,
      defaultAgent = snapshot.defaultAgent ?: prev.defaultAgent,
      defaultModel = snapshot.defaultModel ?: prev.defaultModel,
      defaultThinkingLevel = snapshot.defaultThinkingLevel ?: prev.defaultThinkingLevel,
      defaultMode = snapshot.defaultMode ?: prev.defaultMode,
      ttsMuted = snapshot.ttsMuted ?: prev.ttsMuted,
      ttsProvider = snapshot.ttsProvider ?: prev.ttsProvider,
      tasks = snapshot.tasks.associateBy { it.id },
      boardEntries = snapshot.boardEntries.distinctBy { it.id },
      approvals = snapshot.approvals.filter { it.status == "pending" }.associateBy { it.id },
      chat = dedupedChat.values.toList(),
      feedEvents = snapshot.feedEvents.distinctBy { it.id }.sortedByDescending { it.ts },
      streamingDeltas = emptyMap(),
    )
  }

  fun reduce(prev: KeelUiState, event: ServerProjectionEventDto): KeelUiState = when (event) {
    is ServerProjectionEventDto.HelloOk -> applySnapshot(
      prev.copy(
        linkStatus = LinkStatus.CONNECTED,
        linkError = null,
        machine = event.machine,
        voiceReady = event.voiceReady,
      ),
      event.snapshot,
    )

    is ServerProjectionEventDto.HelloFail -> prev.copy(
      linkStatus = LinkStatus.ERROR,
      linkError = event.error,
    )

    is ServerProjectionEventDto.StateSnapshotEvent -> applySnapshot(prev, event.snapshot)

    is ServerProjectionEventDto.AgentStatus -> prev.copy(
      agentState = event.state,
      statusText = event.statusText,
      streamingDeltas = if (event.state == "idle" || event.state == "error") emptyMap() else prev.streamingDeltas,
    )

    is ServerProjectionEventDto.ChatDelta -> {
      if (event.sessionId != null && event.sessionId != prev.activeSessionId) prev
      else {
        val next = prev.streamingDeltas.toMutableMap()
        next[event.id] = (next[event.id] ?: "") + event.delta
        prev.copy(streamingDeltas = next)
      }
    }

    is ServerProjectionEventDto.ChatFinal -> {
      if (event.entry.sessionId != null && event.entry.sessionId != prev.activeSessionId) prev
      else {
        val nextChat = prev.chat.toMutableList()
        val existingIdx = nextChat.indexOfFirst { it.id == event.entry.id }
        if (existingIdx >= 0) nextChat[existingIdx] = event.entry else nextChat.add(event.entry)
        prev.copy(chat = nextChat, streamingDeltas = emptyMap())
      }
    }

    is ServerProjectionEventDto.TaskUpsert -> {
      val nextTasks = prev.tasks.toMutableMap()
      nextTasks[event.task.id] = event.task
      val updatedInspect = if (prev.inspectedTask?.task?.id == event.task.id) {
        prev.inspectedTask.copy(task = event.task)
      } else {
        prev.inspectedTask
      }
      prev.copy(tasks = nextTasks, inspectedTask = updatedInspect)
    }

    is ServerProjectionEventDto.TaskDetail -> prev.copy(inspectedTask = event.projection)

    is ServerProjectionEventDto.BoardAppend -> {
      if (prev.boardEntries.any { it.id == event.entry.id }) prev
      else prev.copy(boardEntries = prev.boardEntries + event.entry)
    }

    is ServerProjectionEventDto.ApprovalUpsert -> {
      val next = prev.approvals.toMutableMap()
      if (event.approval.status == "pending") {
        next[event.approval.id] = event.approval
      } else {
        next.remove(event.approval.id)
      }
      prev.copy(approvals = next)
    }

    is ServerProjectionEventDto.FeedAppend -> {
      val filtered = prev.feedEvents.filterNot { it.id == event.event.id }
      prev.copy(feedEvents = (listOf(event.event) + filtered).take(80))
    }

    is ServerProjectionEventDto.Notification -> prev.copy(
      lastNotice = "${event.title}: ${event.body}",
    )

    is ServerProjectionEventDto.Error -> prev.copy(lastNotice = event.message)

    is ServerProjectionEventDto.HistoryPage -> {
      val merged = LinkedHashMap<String, ChatEntryDto>()
      for (e in event.entries) merged[e.id] = e
      for (e in prev.chat) merged[e.id] = e
      prev.copy(chat = merged.values.toList())
    }

    is ServerProjectionEventDto.DiffResult -> prev.copy(
      activeDiff = DiffResultState(
        sessionId = event.sessionId,
        summary = event.summary,
        files = event.files,
      ),
    )

    is ServerProjectionEventDto.ShipResult -> prev.copy(
      lastShipResult = event,
      lastNotice = "${event.action}: ${event.output}",
    )
  }
}
