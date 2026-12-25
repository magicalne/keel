package dev.keel.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.KeelUiState
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.protocol.SessionRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

/**
 * Design A Orca 3-level hierarchy drawer:
 *   Pinned Meta Coordinator -> Projects (#main agent) -> Indented Worktree child agents.
 */
@Composable
fun ChatTreeDrawer(
  state: KeelUiState,
  onSelectSession: (String) -> Unit,
  onOpenRepoMain: (RepoRecordDto) -> Unit,
  onCreateWorktree: (repoId: String, branchName: String) -> Unit,
  onOpenWorkspaceSheet: () -> Unit,
  onClose: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  var query by remember { mutableStateOf("") }
  val collapsed = remember { mutableStateMapOf<String, Boolean>() }
  var newWtRepo by remember { mutableStateOf<RepoRecordDto?>(null) }
  var wtBranchDraft by remember { mutableStateOf("") }

  val q = query.trim().lowercase()
  val totalUnread = state.totalUnreadChats
  val sortedRepos = remember(state.repos) {
    state.repos.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
  }
  val metaSession = state.sessions.firstOrNull { it.id == "meta" }
  val repoIds = remember(state.repos) { state.repos.map { it.id }.toSet() }
  val otherSessions = remember(state.sessions, repoIds) {
    state.sessions.filter {
      it.id != "meta" && (it.repoId == null || it.repoId !in repoIds) && !it.id.startsWith("bot-")
    }
  }

  ModalDrawerSheet(
    drawerContainerColor = cs.surfaceContainerLow,
    drawerContentColor = cs.onSurface,
    modifier = Modifier.widthIn(max = 316.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxHeight()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding()
        .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
      // Drawer Header
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "Chats & Worktrees",
          style = MaterialTheme.typography.titleMediumEmphasized,
          color = cs.onSurface,
          modifier = Modifier.weight(1f),
        )
        if (totalUnread > 0) {
          Surface(shape = CircleShape, color = cs.primaryContainer) {
            Text(
              text = "$totalUnread unread",
              style = MaterialTheme.typography.labelSmall,
              color = cs.onPrimaryContainer,
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
          }
          Spacer(Modifier.width(4.dp))
        }
        IconButton(onClick = onClose, modifier = Modifier.size(34.dp)) {
          Icon(KeelIcons.Close, contentDescription = "Close drawer", modifier = Modifier.size(18.dp))
        }
      }

      Spacer(Modifier.height(8.dp))

      // Filter input
      Surface(
        shape = RoundedCornerShape(12.dp),
        color = cs.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Box(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
          if (query.isEmpty()) {
            Text(
              text = "Filter repos or worktrees…",
              style = MaterialTheme.typography.bodySmall,
              color = cs.onSurfaceVariant,
            )
          }
          BasicTextField(
            value = query,
            onValueChange = { query = it },
            singleLine = true,
            textStyle = MaterialTheme.typography.bodySmall.copy(color = cs.onSurface),
            cursorBrush = SolidColor(cs.primary),
            modifier = Modifier
              .fillMaxWidth()
              .semantics { contentDescription = "Filter chats input" },
          )
        }
      }

      Spacer(Modifier.height(10.dp))

      Column(
        modifier = Modifier
          .weight(1f)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        // Pinned Meta Coordinator
        if (q.isEmpty() || "meta coordinator".contains(q)) {
          Text(
            text = "PINNED",
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp, top = 2.dp),
          )
          val metaActive = state.activeSessionId == "meta"
          val metaUnread = if (metaActive) 0 else (metaSession?.unreadCount ?: 0)
          Surface(
            onClick = {
              onSelectSession("meta")
              onClose()
            },
            shape = RoundedCornerShape(14.dp),
            color = if (metaActive) sem.amberContainer else cs.surfaceContainer,
            modifier = Modifier
              .fillMaxWidth()
              .semantics { contentDescription = "Drawer Meta Coordinator" },
          ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp)) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                  modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(sem.amber),
                )
                Spacer(Modifier.width(7.dp))
                Text(
                  text = "Meta Coordinator",
                  style = MaterialTheme.typography.labelLargeEmphasized,
                  color = if (metaActive) sem.onAmberContainer else cs.onSurface,
                  modifier = Modifier.weight(1f),
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                if (metaUnread > 0) {
                  UnreadPill(metaUnread, isAmber = true)
                } else {
                  Text(
                    text = metaSession?.agentKind ?: "pi-durable",
                    style = MaterialTheme.typography.labelSmall,
                    color = cs.onSurfaceVariant,
                    fontFamily = FontFamily.Monospace,
                  )
                }
              }
              val preview = metaSession?.lastMessagePreview
              if (!preview.isNullOrBlank()) {
                Spacer(Modifier.height(3.dp))
                Text(
                  text = preview,
                  style = MaterialTheme.typography.bodySmall,
                  color = cs.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
          }
        }

        if (sortedRepos.isNotEmpty()) {
          Spacer(Modifier.height(6.dp))
          Text(
            text = "PROJECTS & WORKTREES",
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp),
          )
        }

        for (repo in sortedRepos) {
          val mainBot = state.repoBotSession(repo.id)
          val worktrees = state.worktreeSessionsForRepo(repo.id)
          val repoMatches = q.isEmpty() ||
            repo.name.lowercase().contains(q) ||
            (repo.aliases?.any { it.lowercase().contains(q) } == true)
          val matchingWts = if (repoMatches) {
            worktrees
          } else {
            worktrees.filter {
              "${it.worktreeBranch ?: ""} ${it.title}".lowercase().contains(q)
            }
          }
          if (!repoMatches && matchingWts.isEmpty()) continue

          val isCollapsed = collapsed[repo.id] == true && q.isEmpty()
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(top = 6.dp, start = 2.dp, end = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Row(
              modifier = Modifier
                .weight(1f)
                .clip(RoundedCornerShape(8.dp))
                .clickable { collapsed[repo.id] = !(collapsed[repo.id] ?: false) }
                .padding(horizontal = 4.dp, vertical = 3.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Icon(
                imageVector = if (isCollapsed) KeelIcons.ChevronRight else KeelIcons.ChevronDown,
                contentDescription = null,
                tint = cs.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
              )
              Spacer(Modifier.width(4.dp))
              Text(
                text = repo.name,
                style = MaterialTheme.typography.labelMediumEmphasized,
                color = cs.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (!repo.branch.isNullOrBlank()) {
                Spacer(Modifier.width(6.dp))
                Text(
                  text = repo.branch,
                  style = MaterialTheme.typography.labelSmall,
                  color = cs.onSurfaceVariant,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            Surface(
              onClick = {
                wtBranchDraft = "feat-${(worktrees.size + 1)}"
                newWtRepo = repo
              },
              shape = CircleShape,
              color = cs.surfaceContainerHigh,
              modifier = Modifier.semantics { contentDescription = "New worktree in ${repo.name}" },
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Icon(KeelIcons.Plus, contentDescription = null, tint = cs.primary, modifier = Modifier.size(11.dp))
                Spacer(Modifier.width(3.dp))
                Text("wt", style = MaterialTheme.typography.labelSmall, color = cs.primary)
              }
            }
          }

          if (!isCollapsed) {
            val mainActive = mainBot != null && state.activeSessionId == mainBot.id
            val mainUnread = if (mainActive) 0 else (mainBot?.unreadCount ?: 0)
            DrawerChatRow(
              title = "# main",
              subtitle = mainBot?.lastMessagePreview ?: repo.description ?: "${mainBot?.agentKind ?: state.defaultAgent} · ready",
              metaRight = "${mainBot?.agentKind ?: state.defaultAgent} · ${mainBot?.status ?: "idle"}",
              diffSummary = mainBot?.diffSummary,
              dotColor = sessionStatusColor(mainBot?.status ?: "idle", sem.emerald, sem.cyan, sem.amber, sem.danger),
              unread = mainUnread,
              isAmberUnread = mainBot?.status == "waiting_approval",
              selected = mainActive,
              indented = false,
              onClick = {
                if (mainBot != null) onSelectSession(mainBot.id) else onOpenRepoMain(repo)
                onClose()
              },
            )

            for (wt in matchingWts) {
              val wtActive = state.activeSessionId == wt.id
              val wtUnread = if (wtActive) 0 else (wt.unreadCount ?: 0)
              DrawerChatRow(
                title = "↳ ${wt.worktreeBranch ?: wt.title}",
                subtitle = wt.lastMessagePreview ?: wt.statusText.ifBlank { wt.title },
                metaRight = "${wt.agentKind} · ${wt.status}",
                diffSummary = wt.diffSummary,
                dotColor = sessionStatusColor(wt.status, sem.emerald, sem.cyan, sem.amber, sem.danger),
                unread = wtUnread,
                isAmberUnread = wt.status == "waiting_approval",
                selected = wtActive,
                indented = true,
                onClick = {
                  onSelectSession(wt.id)
                  onClose()
                },
              )
            }
          }
        }

        val filteredOther = otherSessions.filter {
          q.isEmpty() || "${it.title} ${it.worktreeBranch ?: ""}".lowercase().contains(q)
        }
        if (filteredOther.isNotEmpty()) {
          Spacer(Modifier.height(6.dp))
          Text(
            text = "OTHER SESSIONS",
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            modifier = Modifier.padding(start = 4.dp),
          )
          for (sess in filteredOther) {
            val active = state.activeSessionId == sess.id
            val unread = if (active) 0 else (sess.unreadCount ?: 0)
            DrawerChatRow(
              title = sess.worktreeBranch ?: sess.title,
              subtitle = sess.lastMessagePreview ?: sess.cwd,
              metaRight = "${sess.agentKind} · ${sess.status}",
              diffSummary = sess.diffSummary,
              dotColor = sessionStatusColor(sess.status, sem.emerald, sem.cyan, sem.amber, sem.danger),
              unread = unread,
              isAmberUnread = sess.status == "waiting_approval",
              selected = active,
              indented = false,
              onClick = {
                onSelectSession(sess.id)
                onClose()
              },
            )
          }
        }
      }

      Spacer(Modifier.height(10.dp))
      FilledTonalButton(
        onClick = {
          onClose()
          onOpenWorkspaceSheet()
        },
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text("Manage repos & workspaces", style = MaterialTheme.typography.labelLargeEmphasized)
      }
    }
  }

  val targetRepo = newWtRepo
  if (targetRepo != null) {
    AlertDialog(
      onDismissRequest = { newWtRepo = null },
      title = { Text("New worktree · ${targetRepo.name}") },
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
              onCreateWorktree(targetRepo.id, name)
              newWtRepo = null
              onClose()
            }
          },
        ) {
          Text("Create")
        }
      },
      dismissButton = {
        TextButton(onClick = { newWtRepo = null }) {
          Text("Cancel")
        }
      },
    )
  }
}

@Composable
private fun DrawerChatRow(
  title: String,
  subtitle: String,
  metaRight: String,
  diffSummary: String?,
  dotColor: Color,
  unread: Int,
  isAmberUnread: Boolean,
  selected: Boolean,
  indented: Boolean,
  onClick: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .height(IntrinsicSize.Min)
      .padding(start = if (indented) 14.dp else 0.dp),
  ) {
    if (indented) {
      Box(
        modifier = Modifier
          .width(2.dp)
          .fillMaxHeight()
          .padding(vertical = 4.dp)
          .clip(CircleShape)
          .background(if (selected) cs.primary else cs.outlineVariant.copy(alpha = 0.6f)),
      )
      Spacer(Modifier.width(6.dp))
    }
    Surface(
      onClick = onClick,
      shape = RoundedCornerShape(12.dp),
      color = if (selected) cs.primaryContainer else cs.surfaceContainer,
      modifier = Modifier.weight(1f),
    ) {
      Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Box(
            modifier = Modifier
              .size(7.dp)
              .clip(CircleShape)
              .background(dotColor),
          )
          Spacer(Modifier.width(6.dp))
          Text(
            text = title,
            style = MaterialTheme.typography.labelMediumEmphasized,
            color = if (selected) cs.onPrimaryContainer else cs.onSurface,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (unread > 0) {
            UnreadPill(unread, isAmber = isAmberUnread)
          }
        }
        Spacer(Modifier.height(2.dp))
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = cs.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(2.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(
            text = metaRight,
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant.copy(alpha = 0.85f),
            modifier = Modifier.weight(1f),
          )
          if (!diffSummary.isNullOrBlank()) {
            Text(
              text = diffSummary,
              style = MaterialTheme.typography.labelSmall,
              color = cs.primary,
              fontFamily = FontFamily.Monospace,
            )
          }
        }
      }
    }
  }
}

@Composable
fun UnreadPill(count: Int, isAmber: Boolean = false) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  Box(
    modifier = Modifier
      .clip(CircleShape)
      .background(if (isAmber) sem.amber else cs.primary)
      .padding(horizontal = 6.dp, vertical = 1.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = count.coerceAtMost(99).toString(),
      style = MaterialTheme.typography.labelSmall,
      fontWeight = FontWeight.Bold,
      color = if (isAmber) Color(0xFF1C1003) else cs.onPrimary,
    )
  }
}

fun sessionStatusColor(
  status: String,
  emerald: Color,
  cyan: Color,
  amber: Color,
  danger: Color,
): Color = when (status) {
  "running", "thinking", "working", "dispatching" -> cyan
  "waiting_approval" -> amber
  "error" -> danger
  else -> emerald
}
