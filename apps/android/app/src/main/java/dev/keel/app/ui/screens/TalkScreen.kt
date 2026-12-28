package dev.keel.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.KeelUiState
import dev.keel.app.data.LinkStatus
import dev.keel.app.protocol.ApprovalRequestDto
import dev.keel.app.protocol.ChatEntryDto
import dev.keel.app.protocol.SessionRecordDto
import dev.keel.app.protocol.TaskRecordDto
import dev.keel.app.ui.components.KeelChatComposer
import dev.keel.app.ui.components.KeelMarkdownText
import dev.keel.app.ui.components.UnreadPill
import dev.keel.app.ui.components.sessionStatusColor
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import dev.keel.app.voice.DictationUiState

/**
 * Chat-First home screen for Keel Android ADE.
 * Same uniform chat experience for Meta, Repo #main bots, and Worktree workers,
 * with sticky approval banner, compact live mission strip, always-visible composer,
 * and consistent ☰ drawer trigger everywhere.
 */
@Composable
fun TalkScreen(
  state: KeelUiState,
  draft: String,
  onDraftChange: (String) -> Unit,
  onSendText: () -> Unit,
  onStartVoice: () -> Unit,
  onAbort: () -> Unit,
  dictation: DictationUiState = DictationUiState(),
  onDictationStart: () -> Unit = {},
  onDictationCancelChange: (Boolean) -> Unit = {},
  onDictationEnd: () -> Unit = {},
  onDictationCancel: () -> Unit = {},
  onOpenMission: (String) -> Unit,
  onOpenMissionsHub: () -> Unit,
  onApprove: (String) -> Unit,
  onDeny: (String) -> Unit,
  onOpenDrawer: () -> Unit,
  onSelectSession: (String) -> Unit,
  onGoMeta: () -> Unit,
  onCreateWorktree: (repoId: String, branchName: String) -> Unit,
  onArchiveSession: (String) -> Unit,
  onOpenSettings: () -> Unit,
  onOpenModelConfig: () -> Unit,
  onOpenDiff: () -> Unit,
  onCompactSession: () -> Unit,
  onNewSession: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val listState = rememberLazyListState()
  val activeSess = state.activeSession
  val inMeta = state.activeSessionId == "meta"
  val totalUnread = state.totalUnreadChats

  val isBusy = remember(inMeta, state.agentState, activeSess?.status) {
    val activeSet = setOf("thinking", "working", "dispatching", "starting")
    if (inMeta) {
      state.agentState in activeSet || (activeSess?.status in activeSet)
    } else {
      activeSess?.status in activeSet
    }
  }

  val roots = remember(state.tasks) {
    state.tasks.values.filter { it.parentTaskId == null || !state.tasks.containsKey(it.parentTaskId) }
  }
  val activeMissions = remember(state.tasks) {
    state.tasks.values
      .filter { it.parentTaskId == null || !state.tasks.containsKey(it.parentTaskId) }
      .filter { root ->
        val group = state.tasks.values.filter { it.rootTaskId == root.rootTaskId }
        group.any { it.status != "done" && it.status != "failed" && it.status != "cancelled" }
      }
      .sortedByDescending { it.updatedAt }
  }
  val recentRepoIds = remember(state.sessions) {
    state.sessions
      .filter { it.repoId != null && (it.lastMessageAt != null || it.worktreeBranch != null || (it.unreadCount ?: 0) > 0) }
      .mapNotNull { it.repoId }
      .toSet()
  }

  var siblingMenuOpen by remember { mutableStateOf(false) }
  var actionsMenuOpen by remember { mutableStateOf(false) }
  var showNewWtDialog by remember { mutableStateOf(false) }
  var wtBranchDraft by remember { mutableStateOf("") }

  LaunchedEffect(state.chat.size, state.streamingDeltas.size, isBusy, state.activeSessionId) {
    val total = state.chat.size + state.streamingDeltas.size + (if (isBusy) 1 else 0)
    if (total > 0) listState.animateScrollToItem((total - 1).coerceAtLeast(0))
  }

  Column(modifier = modifier.fillMaxSize().background(cs.background)) {
    // 1. Unified Header — ☰ ALWAYS visible on left!
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(60.dp)
        .padding(horizontal = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box {
        FilledTonalIconButton(
          onClick = onOpenDrawer,
          colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = cs.surfaceContainerHigh,
            contentColor = cs.onSurface,
          ),
          modifier = Modifier
            .size(40.dp)
            .semantics { contentDescription = "Open chat and worktree tree" },
        ) {
          Icon(KeelIcons.Menu, contentDescription = null, modifier = Modifier.size(19.dp))
        }
        if (totalUnread > 0) {
          Box(
            modifier = Modifier
              .align(Alignment.TopEnd)
              .offset(x = 3.dp, y = (-3).dp)
              .clip(CircleShape)
              .background(cs.primary)
              .padding(horizontal = 5.dp, vertical = 1.dp),
          ) {
            Text(
              text = totalUnread.coerceAtMost(99).toString(),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Bold,
              color = cs.onPrimary,
            )
          }
        }
      }

      Spacer(Modifier.width(10.dp))

      if (inMeta) {
        val wtCount = state.sessions.count { !it.worktreeBranch.isNullOrBlank() }
        val modelShort = activeSess?.modelId?.ifBlank { state.defaultModel } ?: state.defaultModel
        val subLine = buildString {
          append(modelShort.ifBlank { "pi-durable" })
          append(" · ${state.repos.size} repos")
          if (wtCount > 0) append(" · $wtCount wt")
        }
        val dotColor = when (state.linkStatus) {
          LinkStatus.CONNECTED -> sem.emerald
          LinkStatus.CONNECTING -> sem.amber
          LinkStatus.ERROR, LinkStatus.DISCONNECTED -> sem.danger
        }
        val connLabel = when (state.linkStatus) {
          LinkStatus.CONNECTED -> state.machine
          LinkStatus.CONNECTING -> "reconnecting…"
          LinkStatus.ERROR, LinkStatus.DISCONNECTED -> "offline"
        }

        Column(
          modifier = Modifier
            .weight(1f)
            .clip(RoundedCornerShape(10.dp))
            .clickable(onClick = onOpenModelConfig)
            .padding(horizontal = 4.dp, vertical = 2.dp)
            .semantics { contentDescription = "Model and agent controls" },
        ) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
              text = "Meta Coordinator",
              style = MaterialTheme.typography.titleMediumEmphasized,
              color = cs.onBackground,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            Spacer(Modifier.width(2.dp))
            Icon(
              KeelIcons.ChevronDown,
              contentDescription = null,
              tint = cs.onSurfaceVariant,
              modifier = Modifier.size(14.dp),
            )
          }
          Text(
            text = subLine,
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }

        Spacer(Modifier.width(6.dp))
        Surface(
          onClick = onOpenSettings,
          shape = CircleShape,
          color = cs.surfaceContainerHigh,
          modifier = Modifier.semantics { contentDescription = "Connection and settings" },
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dotColor))
            Spacer(Modifier.width(6.dp))
            Text(
              text = connLabel,
              style = MaterialTheme.typography.labelSmall,
              color = if (state.linkStatus == LinkStatus.CONNECTED) cs.onSurfaceVariant else dotColor,
              fontFamily = FontFamily.Monospace,
            )
          }
        }
      } else {
        val repoId = activeSess?.repoId
        val repoName = activeSess?.repoName ?: state.activeRepo?.name ?: "repo"
        val isWorktree = !activeSess?.worktreeBranch.isNullOrBlank()
        val hasWorktreePath = !activeSess?.worktreePath.isNullOrBlank()
        val titleText = if (isWorktree) activeSess?.worktreeBranch ?: activeSess?.title ?: "worktree" else repoName
        val diffPart = activeSess?.diffSummary?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
        val subLine = if (isWorktree) {
          "$repoName · worktree$diffPart"
        } else {
          "# main · ${activeSess?.agentKind ?: state.defaultAgent}$diffPart"
        }
        val dotColor = sessionStatusColor(
          activeSess?.status ?: "idle",
          sem.emerald,
          sem.cyan,
          sem.amber,
          sem.danger,
        )

        Box(modifier = Modifier.weight(1f)) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(RoundedCornerShape(10.dp))
              .clickable(enabled = repoId != null) { siblingMenuOpen = true }
              .padding(horizontal = 4.dp, vertical = 2.dp)
              .semantics { contentDescription = "Switch worktree or branch" },
          ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
              Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dotColor))
              Spacer(Modifier.width(6.dp))
              Text(
                text = titleText,
                style = MaterialTheme.typography.titleSmallEmphasized,
                color = cs.onBackground,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
              )
              if (repoId != null) {
                Icon(
                  KeelIcons.ChevronDown,
                  contentDescription = null,
                  tint = cs.onSurfaceVariant,
                  modifier = Modifier.size(14.dp),
                )
              }
            }
            Text(
              text = subLine,
              style = MaterialTheme.typography.labelSmall,
              color = cs.onSurfaceVariant,
              fontFamily = FontFamily.Monospace,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }

          if (repoId != null) {
            val mainBot = state.repoBotSession(repoId)
            val siblings = state.worktreeSessionsForRepo(repoId)
            DropdownMenu(
              expanded = siblingMenuOpen,
              onDismissRequest = { siblingMenuOpen = false },
            ) {
              if (mainBot != null) {
                SiblingMenuItem(
                  label = "# main",
                  sess = mainBot,
                  selected = mainBot.id == state.activeSessionId,
                  onClick = {
                    siblingMenuOpen = false
                    onSelectSession(mainBot.id)
                  },
                )
              }
              for (wt in siblings) {
                SiblingMenuItem(
                  label = "↳ ${wt.worktreeBranch ?: wt.title}",
                  sess = wt,
                  selected = wt.id == state.activeSessionId,
                  onClick = {
                    siblingMenuOpen = false
                    onSelectSession(wt.id)
                  },
                )
              }
              HorizontalDivider()
              DropdownMenuItem(
                text = { Text("+ New worktree in $repoName…", color = cs.primary) },
                onClick = {
                  siblingMenuOpen = false
                  wtBranchDraft = "feat-${siblings.size + 1}"
                  showNewWtDialog = true
                },
              )
              DropdownMenuItem(
                text = { Text("All chats & repos…") },
                onClick = {
                  siblingMenuOpen = false
                  onOpenDrawer()
                },
              )
            }
          }
        }

        Spacer(Modifier.width(6.dp))
        Surface(
          onClick = onGoMeta,
          shape = CircleShape,
          color = sem.amberContainer,
          modifier = Modifier.semantics { contentDescription = "Return to Meta" },
        ) {
          Text(
            text = "◆ Meta",
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Bold,
            color = sem.onAmberContainer,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
          )
        }
        Spacer(Modifier.width(6.dp))
        Box {
          FilledTonalIconButton(
            onClick = { actionsMenuOpen = true },
            colors = IconButtonDefaults.filledTonalIconButtonColors(
              containerColor = cs.surfaceContainerHigh,
              contentColor = cs.onSurface,
            ),
            modifier = Modifier
              .size(36.dp)
              .semantics { contentDescription = "Session actions" },
          ) {
            Icon(KeelIcons.MoreVert, contentDescription = null, modifier = Modifier.size(18.dp))
          }
          DropdownMenu(
            expanded = actionsMenuOpen,
            onDismissRequest = { actionsMenuOpen = false },
          ) {
            DropdownMenuItem(
              text = {
                val badge = activeSess?.diffSummary?.takeIf { it.isNotBlank() }?.let { " ($it)" } ?: ""
                Text("Diff & Ship$badge")
              },
              onClick = {
                actionsMenuOpen = false
                onOpenDiff()
              },
            )
            DropdownMenuItem(
              text = { Text("Model & Effort") },
              onClick = {
                actionsMenuOpen = false
                onOpenModelConfig()
              },
            )
            DropdownMenuItem(
              text = { Text("Connection & Settings") },
              onClick = {
                actionsMenuOpen = false
                onOpenSettings()
              },
            )
            if (hasWorktreePath) {
              HorizontalDivider()
              DropdownMenuItem(
                text = { Text("Archive worktree", color = sem.danger) },
                onClick = {
                  actionsMenuOpen = false
                  onArchiveSession(activeSess.id)
                },
              )
            }
          }
        }
      }
    }

    // 2. Sticky Approval Banner (visible in EVERY chat whenever decisions wait)
    val topApproval = state.pendingApprovals.firstOrNull()
    if (topApproval != null) {
      StickyApprovalBanner(
        approval = topApproval,
        totalPending = state.pendingApprovals.size,
        onApprove = { onApprove(topApproval.id) },
        onDeny = { onDeny(topApproval.id) },
        onInspect = {
          val rootId = topApproval.taskId?.let { state.tasks[it]?.rootTaskId }
            ?: activeMissions.firstOrNull()?.rootTaskId
          if (rootId != null) onOpenMission(rootId) else onOpenMissionsHub()
        },
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
      )
    }

    // 3. Compact Live Mission Strip (only when active missions exist)
    if (activeMissions.isNotEmpty()) {
      val topMission = activeMissions.first()
      val workerCount = state.tasks.values.count { it.rootTaskId == topMission.rootTaskId && it.id != topMission.id }
      val workerLabel = when {
        workerCount == 1 -> "1 worker"
        workerCount > 1 -> "$workerCount workers"
        else -> topMission.status.replace('_', ' ')
      }
      Surface(
        onClick = { onOpenMission(topMission.rootTaskId) },
        shape = CircleShape,
        color = cs.primaryContainer.copy(alpha = 0.55f),
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 3.dp)
          .semantics { contentDescription = "Active missions" },
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          LoadingIndicator(modifier = Modifier.size(16.dp), color = cs.primary)
          Spacer(Modifier.width(8.dp))
          Text(
            text = "$workerLabel · ${topMission.title}",
            style = MaterialTheme.typography.labelMedium,
            color = cs.onPrimaryContainer,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          Icon(
            KeelIcons.ChevronRight,
            contentDescription = null,
            tint = cs.onPrimaryContainer,
            modifier = Modifier.size(15.dp),
          )
        }
      }
    }

    // 4. Passive emerald return-sync pill when returning to Meta
    if (inMeta && !state.lastReturnedNote.isNullOrBlank()) {
      Surface(
        shape = CircleShape,
        color = sem.emeraldContainer,
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(sem.emerald))
          Spacer(Modifier.width(7.dp))
          Text(
            text = state.lastReturnedNote,
            style = MaterialTheme.typography.labelSmall,
            color = sem.onEmeraldContainer,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }

    // 5. Uniform Chat Stream
    LazyColumn(
      state = listState,
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      if (state.chat.isEmpty() && state.streamingDeltas.isEmpty() && !isBusy) {
        item(key = "talk-empty") {
          Column(
            modifier = Modifier.fillMaxWidth().padding(top = 56.dp, start = 16.dp, end = 16.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Box(
              modifier = Modifier
                .size(60.dp)
                .clip(MaterialShapes.Clover4Leaf.toShape())
                .background(cs.surfaceContainerHigh),
              contentAlignment = Alignment.Center,
            ) {
              Icon(KeelIcons.Talk, contentDescription = null, tint = cs.primary, modifier = Modifier.size(25.dp))
            }
            Spacer(Modifier.height(14.dp))
            Text(
              text = if (inMeta) "Ready on ${state.machine}" else "Direct chat · ${activeSess?.repoName ?: activeSess?.title ?: "agent"}",
              style = MaterialTheme.typography.titleLargeEmphasized,
              color = cs.onBackground,
            )
            Spacer(Modifier.height(6.dp))
            Text(
              text = if (inMeta) {
                "Ask Meta anything, mention @repo, or tap ☰ to jump into any project or worktree."
              } else {
                "Message this agent directly, or use ⋮ for Diff & Ship and Model controls."
              },
              style = MaterialTheme.typography.bodyMedium,
              color = cs.onSurfaceVariant,
            )
            if (inMeta && state.repos.isNotEmpty()) {
              Spacer(Modifier.height(18.dp))
              val quickRepos = remember(state.repos) {
                state.repos.sortedWith(
                  compareByDescending<dev.keel.app.protocol.RepoRecordDto> { it.active }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
                ).take(3)
              }
              Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                for (r in quickRepos) {
                  Surface(
                    onClick = {
                      val bot = state.repoBotSession(r.id)
                      onSelectSession(bot?.id ?: "bot-${r.id}")
                    },
                    shape = CircleShape,
                    color = cs.surfaceContainerHigh,
                  ) {
                    Text(
                      text = "@${r.name}",
                      style = MaterialTheme.typography.labelMedium,
                      color = cs.primary,
                      fontFamily = FontFamily.Monospace,
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    )
                  }
                }
              }
            }
          }
        }
      }

      items(state.chat, key = { "c-${it.id}" }) { entry ->
        if (entry.role == "user") {
          UserUtterance(entry)
        } else {
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            MetaReply(text = entry.text, streaming = false)
            val cited = if (inMeta && !entry.taskIds.isNullOrEmpty()) {
              entry.taskIds.mapNotNull { state.tasks[it] }
            } else if (inMeta && entry.id == state.chat.lastOrNull { it.role == "assistant" }?.id) {
              roots
            } else {
              emptyList()
            }
            for (mission in cited) {
              val childWorkers = state.tasks.values.filter { it.rootTaskId == mission.id && it.id != mission.id }
              val targetTask = childWorkers.firstOrNull() ?: mission
              val linkedSess = state.sessions.firstOrNull { it.taskId == targetTask.id }
                ?: state.sessions.firstOrNull { it.taskId == mission.id }
              LinkedChatCard(
                mission = mission,
                linkedSession = linkedSess,
                workerCount = childWorkers.size,
                onOpenChat = {
                  if (linkedSess != null) onSelectSession(linkedSess.id)
                  else onOpenMission(mission.rootTaskId)
                },
                onInspect = { onOpenMission(mission.rootTaskId) },
              )
            }
          }
        }
      }

      items(state.streamingDeltas.entries.toList(), key = { "s-${it.key}" }) { (_, text) ->
        if (text.isNotBlank()) MetaReply(text = text, streaming = true)
      }

      if (isBusy && state.streamingDeltas.isEmpty()) {
        item(key = "thinking-status") {
          val agentLabel = if (inMeta) "meta" else (activeSess?.agentKind ?: "agent")
          val statusLabel = activeSess?.statusText?.takeIf { it.isNotBlank() }
            ?: state.statusText.takeIf { it.isNotBlank() }
            ?: "thinking…"
          Surface(
            shape = RoundedCornerShape(14.dp),
            color = cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              LoadingIndicator(modifier = Modifier.size(18.dp), color = sem.cyan)
              Spacer(Modifier.width(10.dp))
              Text(
                text = "$agentLabel · $statusLabel",
                style = MaterialTheme.typography.labelMedium,
                color = sem.cyan,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
              Spacer(Modifier.width(8.dp))
              Surface(
                onClick = onAbort,
                shape = CircleShape,
                color = sem.dangerContainer,
                modifier = Modifier.semantics { contentDescription = "Stop thinking" },
              ) {
                Text(
                  text = "Stop",
                  style = MaterialTheme.typography.labelSmall,
                  color = sem.danger,
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
              }
            }
          }
        }
      }
    }

    // 6. Always-visible Chat Composer (no bottom tab bar!)
    val composerPlaceholder = when {
      inMeta -> "Message Meta… (or hold)"
      !activeSess?.worktreeBranch.isNullOrBlank() -> "Message ${activeSess!!.worktreeBranch}… (or hold)"
      else -> "Message ${activeSess?.repoName ?: "agent"}… (or hold)"
    }
    KeelChatComposer(
      draft = draft,
      placeholder = composerPlaceholder,
      isBusy = isBusy,
      isMeta = inMeta,
      dictation = dictation,
      repos = state.repos,
      recentRepoIds = recentRepoIds,
      canDiff = !inMeta || state.activeRepo != null,
      onDraftChange = onDraftChange,
      onSendText = onSendText,
      onStartVoice = onStartVoice,
      onAbort = onAbort,
      onDictationStart = onDictationStart,
      onDictationCancelChange = onDictationCancelChange,
      onDictationEnd = onDictationEnd,
      onDictationCancel = onDictationCancel,
      onOpenModelConfig = onOpenModelConfig,
      onOpenDiff = onOpenDiff,
      onOpenMissions = onOpenMissionsHub,
      onCompactSession = onCompactSession,
      onNewSession = onNewSession,
    )
  }

  val targetRepoId = activeSess?.repoId
  if (showNewWtDialog && targetRepoId != null) {
    AlertDialog(
      onDismissRequest = { showNewWtDialog = false },
      title = { Text("New worktree") },
      text = {
        OutlinedTextField(
          value = wtBranchDraft,
          onValueChange = { wtBranchDraft = it },
          label = { Text("Branch / worktree name") },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
      },
      confirmButton = {
        Button(
          onClick = {
            val name = wtBranchDraft.trim()
            if (name.isNotEmpty()) {
              onCreateWorktree(targetRepoId, name)
              showNewWtDialog = false
            }
          },
        ) {
          Text("Create")
        }
      },
      dismissButton = {
        TextButton(onClick = { showNewWtDialog = false }) {
          Text("Cancel")
        }
      },
    )
  }
}

@Composable
private fun StickyApprovalBanner(
  approval: ApprovalRequestDto,
  totalPending: Int,
  onApprove: () -> Unit,
  onDeny: () -> Unit,
  onInspect: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val sem = LocalKeelSemantics.current
  val cs = MaterialTheme.colorScheme
  Surface(
    shape = RoundedCornerShape(16.dp),
    color = sem.amberContainer,
    modifier = modifier.fillMaxWidth(),
  ) {
    Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(KeelIcons.Shield, contentDescription = null, tint = sem.amber, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(7.dp))
        Text(
          text = if (totalPending > 1) "${approval.toolName} ($totalPending) · ${approval.actionSummary}" else "${approval.toolName} · ${approval.actionSummary}",
          style = MaterialTheme.typography.labelMediumEmphasized,
          color = sem.onAmberContainer,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
      if (approval.payloadPreview.isNotBlank()) {
        Spacer(Modifier.height(3.dp))
        Text(
          text = approval.payloadPreview,
          style = MaterialTheme.typography.labelSmall,
          color = sem.onAmberContainer.copy(alpha = 0.8f),
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(Modifier.height(7.dp))
      Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
        val btnPad = PaddingValues(horizontal = 10.dp, vertical = 4.dp)
        Button(
          onClick = onApprove,
          shape = CircleShape,
          colors = ButtonDefaults.buttonColors(
            containerColor = sem.amber,
            contentColor = Color(0xFF1C1003),
          ),
          contentPadding = btnPad,
          modifier = Modifier
            .height(30.dp)
            .weight(1f)
            .semantics { contentDescription = "Approve decision" },
        ) {
          Text("Approve", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
        }
        FilledTonalButton(
          onClick = onDeny,
          shape = CircleShape,
          colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = sem.dangerContainer,
            contentColor = sem.danger,
          ),
          contentPadding = btnPad,
          modifier = Modifier
            .height(30.dp)
            .weight(0.85f)
            .semantics { contentDescription = "Deny decision" },
        ) {
          Text("Deny", style = MaterialTheme.typography.labelSmall, maxLines = 1, softWrap = false)
        }
        FilledTonalButton(
          onClick = onInspect,
          shape = CircleShape,
          colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = cs.surfaceContainerHighest,
            contentColor = cs.onSurface,
          ),
          contentPadding = btnPad,
          modifier = Modifier
            .height(30.dp)
            .weight(0.9f)
            .semantics { contentDescription = "Inspect decision" },
        ) {
          Text("Inspect", style = MaterialTheme.typography.labelSmall, maxLines = 1, softWrap = false)
        }
      }
    }
  }
}

@Composable
private fun SiblingMenuItem(
  label: String,
  sess: SessionRecordDto,
  selected: Boolean,
  onClick: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val dot = sessionStatusColor(sess.status, sem.emerald, sem.cyan, sem.amber, sem.danger)
  DropdownMenuItem(
    text = {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(7.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(8.dp))
        Text(
          text = label,
          fontFamily = FontFamily.Monospace,
          fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
          color = if (selected) cs.primary else cs.onSurface,
          modifier = Modifier.weight(1f, fill = false),
        )
        val unread = if (selected) 0 else (sess.unreadCount ?: 0)
        if (unread > 0) {
          Spacer(Modifier.width(8.dp))
          UnreadPill(unread, isAmber = sess.status == "waiting_approval")
        } else if (!sess.diffSummary.isNullOrBlank()) {
          Spacer(Modifier.width(8.dp))
          Text(sess.diffSummary, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
        }
      }
    },
    onClick = onClick,
  )
}

@Composable
private fun UserUtterance(entry: ChatEntryDto) {
  val cs = MaterialTheme.colorScheme
  Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
    Surface(
      shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp, bottomStart = 22.dp, bottomEnd = 6.dp),
      color = cs.primaryContainer,
      modifier = Modifier.widthIn(max = 296.dp),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 15.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (entry.source == "voice") {
          Icon(KeelIcons.Mic, contentDescription = null, tint = cs.onPrimaryContainer, modifier = Modifier.size(15.dp))
          Spacer(Modifier.width(7.dp))
        }
        Text(entry.text, style = MaterialTheme.typography.bodyLarge, color = cs.onPrimaryContainer)
      }
    }
  }
}

@Composable
private fun MetaReply(text: String, streaming: Boolean) {
  val cs = MaterialTheme.colorScheme
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(IntrinsicSize.Min)
        .padding(end = 14.dp),
      verticalAlignment = Alignment.Top,
    ) {
      Box(
        modifier = Modifier
          .width(3.dp)
          .fillMaxHeight()
          .clip(CircleShape)
          .background(cs.primary),
      )
      Spacer(Modifier.width(12.dp))
      KeelMarkdownText(
        text = text,
        textColor = cs.onBackground,
        modifier = Modifier.weight(1f),
      )
    }
    if (streaming) {
      LinearWavyProgressIndicator(
        modifier = Modifier
          .padding(start = 15.dp)
          .width(120.dp),
        color = cs.primary,
        trackColor = cs.primaryContainer,
      )
    }
  }
}

@Composable
private fun LinkedChatCard(
  mission: TaskRecordDto,
  linkedSession: SessionRecordDto?,
  workerCount: Int,
  onOpenChat: () -> Unit,
  onInspect: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val statusKey = linkedSession?.status ?: mission.status
  val dotColor = sessionStatusColor(statusKey, sem.emerald, sem.cyan, sem.amber, sem.danger)
  val title = when {
    linkedSession?.worktreeBranch != null -> "${linkedSession.repoName ?: "repo"} / ↳ ${linkedSession.worktreeBranch}"
    else -> mission.title
  }
  val preview = linkedSession?.lastMessagePreview ?: mission.lod0Summary
  val unread = linkedSession?.unreadCount ?: 0
  val metaLabel = buildString {
    append(linkedSession?.agentKind ?: mission.adapterKind ?: "worker")
    append(" · ")
    append(statusKey.replace('_', ' '))
    if (workerCount > 1) append(" · $workerCount workers")
  }

  Surface(
    onClick = onOpenChat,
    shape = RoundedCornerShape(16.dp),
    color = cs.surfaceContainer,
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 15.dp),
  ) {
    Column(modifier = Modifier.padding(horizontal = 13.dp, vertical = 10.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(dotColor))
        Spacer(Modifier.width(7.dp))
        Text(
          text = title,
          style = MaterialTheme.typography.labelLargeEmphasized,
          color = cs.onSurface,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (unread > 0) {
          UnreadPill(unread, isAmber = statusKey == "waiting_approval")
        } else {
          Text("Open ›", style = MaterialTheme.typography.labelSmall, color = cs.primary)
        }
      }
      if (preview.isNotBlank()) {
        Spacer(Modifier.height(3.dp))
        Text(
          text = preview,
          style = MaterialTheme.typography.bodySmall,
          color = cs.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(Modifier.height(5.dp))
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          text = metaLabel,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSurfaceVariant,
          modifier = Modifier.weight(1f),
        )
        val diff = linkedSession?.diffSummary
        if (!diff.isNullOrBlank()) {
          Text(
            text = diff,
            style = MaterialTheme.typography.labelSmall,
            color = cs.primary,
            fontFamily = FontFamily.Monospace,
          )
          Spacer(Modifier.width(8.dp))
        }
        Text(
          text = "Inspect",
          style = MaterialTheme.typography.labelSmall,
          color = cs.primary,
          modifier = Modifier.clickable(onClick = onInspect),
        )
      }
    }
  }
}
