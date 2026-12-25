package dev.keel.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearWavyProgressIndicator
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.KeelUiState
import dev.keel.app.data.LinkStatus
import dev.keel.app.protocol.ChatEntryDto
import dev.keel.app.protocol.SessionRecordDto
import dev.keel.app.protocol.TaskRecordDto
import dev.keel.app.ui.components.UnreadPill
import dev.keel.app.ui.components.sessionStatusColor
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

@Composable
fun TalkScreen(
  state: KeelUiState,
  onOpenMission: (String) -> Unit,
  onOpenDrawer: () -> Unit = {},
  onSelectSession: (String) -> Unit = {},
  onGoMeta: () -> Unit = {},
  onNavigateBack: () -> Unit = {},
  onCreateWorktree: (repoId: String, branchName: String) -> Unit = { _, _ -> },
  onOpenSettings: () -> Unit = {},
  onOpenModelConfig: () -> Unit = {},
  onOpenReview: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val listState = rememberLazyListState()
  val activeSess = state.activeSession
  val inMeta = state.activeSessionId == "meta"
  val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
  val roots = state.tasks.values.filter { it.parentTaskId == null || !state.tasks.containsKey(it.parentTaskId) }

  var siblingMenuOpen by remember { mutableStateOf(false) }
  var showNewWtDialog by remember { mutableStateOf(false) }
  var wtBranchDraft by remember { mutableStateOf("") }

  LaunchedEffect(state.chat.size, state.streamingDeltas.size, state.activeSessionId) {
    val total = state.chat.size + state.streamingDeltas.size
    if (total > 0) listState.animateScrollToItem((total - 1).coerceAtLeast(0))
  }

  Column(modifier = modifier.fillMaxSize().background(cs.background)) {
    // Design A Chat-App Header
    if (inMeta) {
      val totalUnread = state.totalUnreadChats
      val wtCount = state.sessions.count { it.worktreeBranch != null }
      val dotColor = when (state.linkStatus) {
        LinkStatus.CONNECTED -> sem.emerald
        LinkStatus.CONNECTING -> sem.amber
        LinkStatus.ERROR, LinkStatus.DISCONNECTED -> sem.danger
      }
      val modelShort = activeSess?.modelId?.ifBlank { state.defaultModel } ?: state.defaultModel
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .height(62.dp)
          .padding(horizontal = 14.dp),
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
        Spacer(Modifier.width(12.dp))
        Column(
          modifier = Modifier
            .weight(1f)
            .clickable(onClick = onOpenModelConfig),
        ) {
          Text(
            text = "Meta Coordinator",
            style = MaterialTheme.typography.titleMediumEmphasized,
            color = cs.onBackground,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text = "${state.repos.size} repos · $wtCount wt · ${modelShort.ifBlank { "pi-durable" }}",
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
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
            Box(
              modifier = Modifier
                .size(7.dp)
                .clip(CircleShape)
                .background(dotColor),
            )
            Spacer(Modifier.width(6.dp))
            Text(
              text = if (state.linkStatus == LinkStatus.CONNECTED) state.machine else "offline",
              style = MaterialTheme.typography.labelSmall,
              color = if (state.linkStatus == LinkStatus.CONNECTED) cs.onSurfaceVariant else dotColor,
              fontFamily = FontFamily.Monospace,
            )
          }
        }
      }
    } else {
      val repoId = activeSess?.repoId
      val repoName = activeSess?.repoName ?: state.activeRepo?.name ?: "repo"
      val isWorktree = !activeSess?.worktreeBranch.isNullOrBlank()
      val isMainBot = activeSess?.id?.startsWith("bot-") == true
      val titleText = when {
        isWorktree -> activeSess?.worktreeBranch ?: activeSess?.title ?: "worktree"
        isMainBot -> "$repoName · main"
        else -> activeSess?.title ?: "Session"
      }
      val diffPart = activeSess?.diffSummary?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""
      val subLine = "$repoName · ${if (isWorktree) "worktree" else "main"}$diffPart"
      val dotColor = sessionStatusColor(
        activeSess?.status ?: "idle",
        sem.emerald,
        sem.cyan,
        sem.amber,
        sem.danger,
      )

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .height(62.dp)
          .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        FilledTonalIconButton(
          onClick = onNavigateBack,
          colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = cs.surfaceContainerHigh,
            contentColor = cs.onSurface,
          ),
          modifier = Modifier
            .size(38.dp)
            .semantics { contentDescription = "Back" },
        ) {
          Icon(KeelIcons.Back, contentDescription = null, modifier = Modifier.size(18.dp))
        }
        Spacer(Modifier.width(10.dp))
        Box(modifier = Modifier.weight(1f)) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clickable(enabled = repoId != null) { siblingMenuOpen = true }
              .semantics { contentDescription = "Switch worktree or branch" },
          ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
              Box(
                modifier = Modifier
                  .size(7.dp)
                  .clip(CircleShape)
                  .background(dotColor),
              )
              Spacer(Modifier.width(6.dp))
              Text(
                text = titleText,
                style = MaterialTheme.typography.titleSmallEmphasized,
                color = cs.onBackground,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
              Text(
                text = subLine,
                style = MaterialTheme.typography.labelSmall,
                color = cs.onSurfaceVariant,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
              )
              if (repoId != null) {
                Icon(
                  KeelIcons.ChevronDown,
                  contentDescription = null,
                  tint = cs.onSurfaceVariant,
                  modifier = Modifier.size(13.dp),
                )
              }
            }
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
          onClick = onOpenReview,
          shape = CircleShape,
          color = cs.surfaceContainerHigh,
        ) {
          Text(
            text = "Diff",
            style = MaterialTheme.typography.labelSmall,
            color = cs.primary,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
          )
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
      }
    }

    // Subtle passive context-sync banner when returning to Meta from a direct repo/worktree chat
    if (inMeta && !state.lastReturnedNote.isNullOrBlank()) {
      Surface(
        shape = CircleShape,
        color = sem.emeraldContainer,
        modifier = Modifier
          .padding(horizontal = 16.dp, vertical = 4.dp),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(6.dp)
              .clip(CircleShape)
              .background(sem.emerald),
          )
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

    LazyColumn(
      state = listState,
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 128.dp + navBottom),
      verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
      if (state.chat.isEmpty() && state.streamingDeltas.isEmpty()) {
        item(key = "talk-empty") {
          Column(
            modifier = Modifier.fillMaxWidth().padding(top = 72.dp, start = 20.dp, end = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Box(
              modifier = Modifier
                .size(64.dp)
                .clip(MaterialShapes.Clover4Leaf.toShape())
                .background(cs.surfaceContainerHigh),
              contentAlignment = Alignment.Center,
            ) {
              Icon(KeelIcons.Talk, contentDescription = null, tint = cs.primary, modifier = Modifier.size(26.dp))
            }
            Spacer(Modifier.height(16.dp))
            Text(
              text = if (inMeta) "Clean command thread" else "Direct project agent chat",
              style = MaterialTheme.typography.titleLargeEmphasized,
              color = cs.onBackground,
            )
            Spacer(Modifier.height(6.dp))
            Text(
              text = if (inMeta) {
                "Tap ☰ to jump into any repo or worktree, or mention @repo directly."
              } else {
                "Tap ◆ Meta or press Back anytime to return to Meta Coordinator."
              },
              style = MaterialTheme.typography.bodyMedium,
              color = cs.onSurfaceVariant,
            )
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
    }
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
      shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp, bottomStart = 24.dp, bottomEnd = 6.dp),
      color = cs.primaryContainer,
      modifier = Modifier.widthIn(max = 296.dp),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 16.dp, vertical = 11.dp),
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
        .padding(end = 18.dp),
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
      Text(
        text = text,
        style = MaterialTheme.typography.bodyLarge,
        color = cs.onBackground,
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
