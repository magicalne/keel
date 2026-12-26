package dev.keel.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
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
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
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

private enum class DrawerTab {
  ACTIVE,
  REPOS,
}

private enum class DrawerFilter(val label: String) {
  ALL("All"),
  UNREAD("Unread"),
  DIFF("Has diff"),
}

private val WORKING_STATES = setOf("starting", "working", "thinking", "dispatching")
private val NEEDS_YOU_STATES = setOf("waiting_approval", "error")

private fun formatRelativeTime(ts: Long?): String {
  if (ts == null || ts <= 0L) return ""
  val diffMs = (System.currentTimeMillis() - ts).coerceAtLeast(0L)
  val min = diffMs / 60_000L
  return when {
    min < 1L -> "just now"
    min < 60L -> "${min}m"
    min < 1440L -> "${min / 60L}h"
    else -> "${min / 1440L}d"
  }
}

private fun isSessionActiveInWorkbench(s: SessionRecordDto, activeSessionId: String): Boolean =
  !s.worktreeBranch.isNullOrBlank() ||
    s.status in WORKING_STATES ||
    s.status in NEEDS_YOU_STATES ||
    (s.unreadCount ?: 0) > 0 ||
    !s.diffSummary.isNullOrBlank() ||
    s.lastMessageAt != null ||
    s.id == activeSessionId

private fun matchesFilter(s: SessionRecordDto, activeSessionId: String, filter: DrawerFilter): Boolean =
  when (filter) {
    DrawerFilter.ALL -> true
    DrawerFilter.UNREAD -> s.id != activeSessionId && (s.unreadCount ?: 0) > 0
    DrawerFilter.DIFF -> !s.diffSummary.isNullOrBlank()
  }

/**
 * Orca-inspired `Active | Repos` drawer for 30-50+ repo workspaces:
 *   - Active tab (default): Pinned Meta -> Needs You -> Working -> Done / Ready (never dumps dormant repos)
 *   - Repos tab: Full catalog; dormant repos are 1 compact row with ☾; active/worktree repos expand
 *     into indented `# main` + collapsible `N worktrees ▾` vertical guide rail.
 *   - Bottom thumb-zone `[Filter] [Search] [+]` bar — never hijacks soft keyboard on open.
 */
@Composable
fun ChatTreeDrawer(
  state: KeelUiState,
  isOpen: Boolean,
  onSelectSession: (String) -> Unit,
  onOpenRepoMain: (RepoRecordDto) -> Unit,
  onCreateWorktree: (repoId: String, branchName: String) -> Unit,
  onCloseWorktree: (sessionId: String) -> Unit,
  onDismissSession: (sessionId: String) -> Unit,
  onOpenMissions: () -> Unit,
  onOpenSettings: () -> Unit,
  onClose: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val focusManager = LocalFocusManager.current
  var tab by remember { mutableStateOf(DrawerTab.ACTIVE) }
  var filter by remember { mutableStateOf(DrawerFilter.ALL) }
  var filterMenuOpen by remember { mutableStateOf(false) }
  var searchActive by remember { mutableStateOf(false) }
  var query by remember { mutableStateOf("") }
  val searchFocus = remember { FocusRequester() }
  val collapsed = remember { mutableStateMapOf<String, Boolean>() }
  val wtCollapsed = remember { mutableStateMapOf<String, Boolean>() }
  var newWtOpen by remember { mutableStateOf(false) }
  var newWtRepo by remember { mutableStateOf<RepoRecordDto?>(null) }
  var wtBranchDraft by remember { mutableStateOf("") }
  var wtRepoMenuOpen by remember { mutableStateOf(false) }

  LaunchedEffect(isOpen) {
    if (isOpen) {
      focusManager.clearFocus(force = true)
    } else {
      searchActive = false
      query = ""
      filterMenuOpen = false
    }
  }

  LaunchedEffect(searchActive) {
    if (searchActive) {
      runCatching { searchFocus.requestFocus() }
    }
  }

  val q = query.trim().lowercase()
  val totalUnread = state.totalUnreadChats
  val sortedRepos = remember(state.repos) {
    state.repos.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
  }
  val metaSession = state.sessions.firstOrNull { it.id == "meta" }
  val nonMetaSessions = remember(state.sessions) {
    state.sessions.filter { it.id != "meta" }
  }
  val activeSessions = remember(nonMetaSessions, state.activeSessionId, filter) {
    nonMetaSessions
      .filter { isSessionActiveInWorkbench(it, state.activeSessionId) }
      .filter { matchesFilter(it, state.activeSessionId, filter) }
  }
  val needsYou = remember(activeSessions) {
    activeSessions
      .filter { it.status in NEEDS_YOU_STATES }
      .sortedByDescending { it.lastMessageAt ?: it.updatedAt }
  }
  val working = remember(activeSessions) {
    activeSessions
      .filter { it.status in WORKING_STATES }
      .sortedByDescending { it.lastMessageAt ?: it.updatedAt }
  }
  val doneReady = remember(activeSessions) {
    activeSessions
      .filter { it.status !in NEEDS_YOU_STATES && it.status !in WORKING_STATES }
      .sortedByDescending { it.lastMessageAt ?: it.updatedAt }
  }
  val quietDismissibleBots = remember(doneReady, state.activeSessionId) {
    doneReady.filter {
      it.id.startsWith("bot-") &&
        it.id != state.activeSessionId &&
        (it.unreadCount ?: 0) == 0 &&
        it.diffSummary.isNullOrBlank() &&
        it.status == "idle"
    }
  }
  val activeAlertCount = state.pendingApprovals.size + state.activeTaskCount

  val openNewWtDialog: (RepoRecordDto?) -> Unit = { repo ->
    val target = repo ?: state.activeRepo ?: sortedRepos.firstOrNull()
    if (target != null) {
      val existingCount = state.worktreeSessionsForRepo(target.id).size
      newWtRepo = target
      wtBranchDraft = "feat-${existingCount + 1}"
      wtRepoMenuOpen = false
      newWtOpen = true
    }
  }

  ModalDrawerSheet(
    drawerContainerColor = cs.surfaceContainerLow,
    drawerContentColor = cs.onSurface,
    modifier = Modifier.widthIn(max = 320.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxHeight()
        .statusBarsPadding()
        .navigationBarsPadding()
        .imePadding()
        .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
      // 1. Header
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = "Chats & Repos",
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

      // 2. Segmented Active | Repos toggle
      val toggleColors = ToggleButtonDefaults.tonalToggleButtonColors(
        containerColor = cs.surfaceContainerHigh,
        contentColor = cs.onSurfaceVariant,
        checkedContainerColor = cs.primary,
        checkedContentColor = cs.onPrimary,
      )
      val activeLabel = if (activeSessions.isNotEmpty()) "Active (${activeSessions.size})" else "Active"
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        TonalToggleButton(
          checked = tab == DrawerTab.ACTIVE,
          onCheckedChange = { if (it) tab = DrawerTab.ACTIVE },
          shapes = ButtonGroupDefaults.connectedLeadingButtonShapes(),
          colors = toggleColors,
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
          modifier = Modifier
            .weight(1f)
            .semantics { contentDescription = "Active sessions tab" },
        ) {
          Text(
            text = activeLabel,
            style = MaterialTheme.typography.labelMediumEmphasized,
            maxLines = 1,
            softWrap = false,
          )
        }
        TonalToggleButton(
          checked = tab == DrawerTab.REPOS,
          onCheckedChange = { if (it) tab = DrawerTab.REPOS },
          shapes = ButtonGroupDefaults.connectedTrailingButtonShapes(),
          colors = toggleColors,
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 8.dp),
          modifier = Modifier
            .weight(1f)
            .semantics { contentDescription = "Repos workspaces tab" },
        ) {
          Text(
            text = "Repos (${sortedRepos.size})",
            style = MaterialTheme.typography.labelMediumEmphasized,
            maxLines = 1,
            softWrap = false,
          )
        }
      }

      // 3. Dismissible active filter pill
      if (filter != DrawerFilter.ALL) {
        Spacer(Modifier.height(8.dp))
        Surface(
          onClick = { filter = DrawerFilter.ALL },
          shape = CircleShape,
          color = cs.secondaryContainer,
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = "Filter: ${filter.label}",
              style = MaterialTheme.typography.labelSmall,
              color = cs.onSecondaryContainer,
            )
            Spacer(Modifier.width(6.dp))
            Icon(
              KeelIcons.Close,
              contentDescription = "Clear filter",
              tint = cs.onSecondaryContainer,
              modifier = Modifier.size(12.dp),
            )
          }
        }
      }

      Spacer(Modifier.height(10.dp))

      // 4. Scrollable content area
      Column(
        modifier = Modifier
          .weight(1f)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(5.dp),
      ) {
        if (q.isNotEmpty()) {
          // Unified instant search across Meta, active sessions/worktrees, AND all catalog repos
          if ("meta coordinator".contains(q)) {
            PinnedMetaCard(
              metaSession = metaSession,
              isActive = state.activeSessionId == "meta",
              onClick = {
                onSelectSession("meta")
                onClose()
              },
            )
          }
          val matchingSessions = nonMetaSessions
            .filter {
              "${it.title} ${it.repoName ?: ""} ${it.worktreeBranch ?: ""}".lowercase().contains(q)
            }
            .filter { isSessionActiveInWorkbench(it, state.activeSessionId) }
            .filter { matchesFilter(it, state.activeSessionId, filter) }
          if (matchingSessions.isNotEmpty()) {
            SectionHeader("CHATS & WORKTREES (${matchingSessions.size})")
            for (sess in matchingSessions) {
              ActiveSessionRow(
                sess = sess,
                selected = state.activeSessionId == sess.id,
                onClick = {
                  onSelectSession(sess.id)
                  onClose()
                },
                onDismissOrArchive = {
                  if (!sess.worktreeBranch.isNullOrBlank()) onCloseWorktree(sess.id)
                  else onDismissSession(sess.id)
                },
              )
            }
          }
          val matchingRepos = sortedRepos.filter { repo ->
            repo.name.lowercase().contains(q) ||
              (repo.aliases?.any { it.lowercase().contains(q) } == true)
          }
          if (matchingRepos.isNotEmpty()) {
            Spacer(Modifier.height(4.dp))
            SectionHeader("REPOSITORIES (${matchingRepos.size})")
            for (repo in matchingRepos) {
              val mainBot = state.repoBotSession(repo.id)
              DormantRepoRow(
                repo = repo,
                onOpen = {
                  if (mainBot != null) onSelectSession(mainBot.id) else onOpenRepoMain(repo)
                  onClose()
                },
                onNewWorktree = { openNewWtDialog(repo) },
              )
            }
          }
          if (!"meta coordinator".contains(q) && matchingSessions.isEmpty() && matchingRepos.isEmpty()) {
            Surface(
              shape = RoundedCornerShape(12.dp),
              color = cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(
                text = "No matches for \"$query\"",
                style = MaterialTheme.typography.bodySmall,
                color = cs.onSurfaceVariant,
                modifier = Modifier.padding(14.dp),
              )
            }
          }
        } else if (tab == DrawerTab.ACTIVE) {
          SectionHeader("PINNED")
          PinnedMetaCard(
            metaSession = metaSession,
            isActive = state.activeSessionId == "meta",
            onClick = {
              onSelectSession("meta")
              onClose()
            },
          )

          if (needsYou.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            SectionHeader("NEEDS YOU", accent = sem.amber)
            for (sess in needsYou) {
              ActiveSessionRow(
                sess = sess,
                selected = state.activeSessionId == sess.id,
                onClick = {
                  onSelectSession(sess.id)
                  onClose()
                },
                onDismissOrArchive = if (!sess.worktreeBranch.isNullOrBlank()) {
                  { onCloseWorktree(sess.id) }
                } else null,
              )
            }
          }

          if (working.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            SectionHeader("WORKING", accent = sem.amber)
            for (sess in working) {
              ActiveSessionRow(
                sess = sess,
                selected = state.activeSessionId == sess.id,
                onClick = {
                  onSelectSession(sess.id)
                  onClose()
                },
                onDismissOrArchive = null,
              )
            }
          }

          if (doneReady.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            Row(
              modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = "DONE / READY",
                style = MaterialTheme.typography.labelSmall,
                color = cs.onSurfaceVariant,
                modifier = Modifier.weight(1f),
              )
              if (quietDismissibleBots.size >= 2) {
                Text(
                  text = "Tidy quiet (${quietDismissibleBots.size})",
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.Medium,
                  color = cs.primary,
                  modifier = Modifier
                    .clip(CircleShape)
                    .clickable {
                      for (bot in quietDismissibleBots) {
                        onDismissSession(bot.id)
                      }
                    }
                    .padding(horizontal = 6.dp, vertical = 2.dp),
                )
              }
            }
            for (sess in doneReady) {
              val isWt = !sess.worktreeBranch.isNullOrBlank()
              val canDismiss = isWt || (sess.id.startsWith("bot-") && sess.id != state.activeSessionId)
              ActiveSessionRow(
                sess = sess,
                selected = state.activeSessionId == sess.id,
                onClick = {
                  onSelectSession(sess.id)
                  onClose()
                },
                onDismissOrArchive = if (canDismiss) {
                  { if (isWt) onCloseWorktree(sess.id) else onDismissSession(sess.id) }
                } else null,
              )
            }
          }

          if (activeSessions.isEmpty()) {
            Spacer(Modifier.height(10.dp))
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(
                modifier = Modifier.padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
              ) {
                Text(
                  text = if (filter == DrawerFilter.ALL) "No active chats yet" else "No matching chats",
                  style = MaterialTheme.typography.labelLargeEmphasized,
                  color = cs.onSurface,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                  text = if (filter == DrawerFilter.ALL) {
                    "Pick a repo to start working, or mention @repo in Meta."
                  } else {
                    "Clear the ${filter.label} filter to see active sessions."
                  },
                  style = MaterialTheme.typography.bodySmall,
                  color = cs.onSurfaceVariant,
                )
                Spacer(Modifier.height(10.dp))
                FilledTonalButton(
                  onClick = {
                    if (filter == DrawerFilter.ALL) tab = DrawerTab.REPOS
                    else filter = DrawerFilter.ALL
                  },
                  shape = CircleShape,
                  contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                ) {
                  Text(
                    text = if (filter == DrawerFilter.ALL) "Browse ${sortedRepos.size} repos" else "Clear filter",
                    style = MaterialTheme.typography.labelMedium,
                  )
                }
              }
            }
          }
        } else {
          // REPOS tab: full workspace catalog — dormant repos collapsed to 1 row with ☾;
          // active/worktree repos expand into indented # main + collapsible worktree rail.
          val filteredRepos = sortedRepos.filter { repo ->
            if (filter == DrawerFilter.ALL) true
            else {
              val mainBot = state.repoBotSession(repo.id)
              val wts = state.worktreeSessionsForRepo(repo.id)
              (mainBot != null && matchesFilter(mainBot, state.activeSessionId, filter)) ||
                wts.any { matchesFilter(it, state.activeSessionId, filter) }
            }
          }
          if (filteredRepos.isEmpty()) {
            Surface(
              shape = RoundedCornerShape(12.dp),
              color = cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(
                text = if (filter == DrawerFilter.ALL) "No repositories in workspace." else "No repos match filter: ${filter.label}.",
                style = MaterialTheme.typography.bodySmall,
                color = cs.onSurfaceVariant,
                modifier = Modifier.padding(14.dp),
              )
            }
          } else {
            filteredRepos.forEachIndexed { idx, repo ->
              val mainBot = state.repoBotSession(repo.id)
              val worktrees = state.worktreeSessionsForRepo(repo.id)
              val isExpandedRepo = worktrees.isNotEmpty() ||
                (mainBot != null && isSessionActiveInWorkbench(mainBot, state.activeSessionId))

              if (!isExpandedRepo) {
                DormantRepoRow(
                  repo = repo,
                  onOpen = {
                    if (mainBot != null) onSelectSession(mainBot.id) else onOpenRepoMain(repo)
                    onClose()
                  },
                  onNewWorktree = { openNewWtDialog(repo) },
                )
                if (idx < filteredRepos.lastIndex) {
                  HorizontalDivider(color = cs.outlineVariant.copy(alpha = 0.22f))
                }
              } else {
                val repoCollapsed = collapsed[repo.id] == true
                val wtsHidden = wtCollapsed[repo.id] == true
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp, start = 2.dp, end = 2.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Row(
                    modifier = Modifier
                      .weight(1f)
                      .clip(RoundedCornerShape(8.dp))
                      .clickable { collapsed[repo.id] = !repoCollapsed }
                      .padding(horizontal = 4.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Icon(
                      imageVector = if (repoCollapsed) KeelIcons.ChevronRight else KeelIcons.ChevronDown,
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
                      )
                    }
                  }
                  Surface(
                    onClick = { openNewWtDialog(repo) },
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

                if (!repoCollapsed) {
                  val mainActive = mainBot != null && state.activeSessionId == mainBot.id
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .height(IntrinsicSize.Min)
                      .padding(start = 10.dp),
                  ) {
                    Box(
                      modifier = Modifier
                        .width(2.dp)
                        .fillMaxHeight()
                        .padding(vertical = 3.dp)
                        .clip(CircleShape)
                        .background(cs.outlineVariant.copy(alpha = 0.45f)),
                    )
                    Spacer(Modifier.width(6.dp))
                    Column(
                      modifier = Modifier.weight(1f),
                      verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                      RepoTreeRow(
                        title = "# main",
                        sess = mainBot,
                        selected = mainActive,
                        isDormant = mainBot == null || (!isSessionActiveInWorkbench(mainBot, state.activeSessionId)),
                        onClick = {
                          if (mainBot != null) onSelectSession(mainBot.id) else onOpenRepoMain(repo)
                          onClose()
                        },
                        onCloseSession = null,
                      )

                      if (worktrees.isNotEmpty()) {
                        Row(
                          modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { wtCollapsed[repo.id] = !wtsHidden }
                            .padding(horizontal = 6.dp, vertical = 3.dp)
                            .semantics { contentDescription = "Toggle worktrees for ${repo.name}" },
                          verticalAlignment = Alignment.CenterVertically,
                        ) {
                          Text(
                            text = "${worktrees.size} worktree${if (worktrees.size == 1) "" else "s"}",
                            style = MaterialTheme.typography.labelSmall,
                            color = cs.onSurfaceVariant,
                          )
                          Spacer(Modifier.width(4.dp))
                          Icon(
                            imageVector = if (wtsHidden) KeelIcons.ChevronRight else KeelIcons.ChevronDown,
                            contentDescription = null,
                            tint = cs.onSurfaceVariant,
                            modifier = Modifier.size(12.dp),
                          )
                        }
                        if (!wtsHidden) {
                          Row(
                            modifier = Modifier
                              .fillMaxWidth()
                              .height(IntrinsicSize.Min)
                              .padding(start = 8.dp),
                          ) {
                            Box(
                              modifier = Modifier
                                .width(2.dp)
                                .fillMaxHeight()
                                .padding(vertical = 3.dp)
                                .clip(CircleShape)
                                .background(cs.outlineVariant.copy(alpha = 0.55f)),
                            )
                            Spacer(Modifier.width(6.dp))
                            Column(
                              modifier = Modifier.weight(1f),
                              verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                              for (wt in worktrees) {
                                RepoTreeRow(
                                  title = "↳ ${wt.worktreeBranch ?: wt.title}",
                                  sess = wt,
                                  selected = state.activeSessionId == wt.id,
                                  isDormant = false,
                                  onClick = {
                                    onSelectSession(wt.id)
                                    onClose()
                                  },
                                  onCloseSession = { onCloseWorktree(wt.id) },
                                )
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      Spacer(Modifier.height(8.dp))

      // 5. Compact utility row
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        FilledTonalButton(
          onClick = {
            onClose()
            onOpenMissions()
          },
          shape = RoundedCornerShape(12.dp),
          contentPadding = PaddingValues(horizontal = 10.dp, vertical = 9.dp),
          modifier = Modifier
            .weight(1.1f)
            .semantics { contentDescription = "Open missions and feed" },
        ) {
          Text(
            text = if (activeAlertCount > 0) "Missions ($activeAlertCount)" else "Missions & Feed",
            style = MaterialTheme.typography.labelMediumEmphasized,
            maxLines = 1,
            softWrap = false,
          )
        }
        FilledTonalButton(
          onClick = {
            onClose()
            onOpenSettings()
          },
          shape = RoundedCornerShape(12.dp),
          contentPadding = PaddingValues(horizontal = 10.dp, vertical = 9.dp),
          modifier = Modifier
            .weight(0.9f)
            .semantics { contentDescription = "Open settings and repos" },
        ) {
          Text(
            text = "Settings",
            style = MaterialTheme.typography.labelMediumEmphasized,
            maxLines = 1,
            softWrap = false,
          )
        }
      }

      Spacer(Modifier.height(8.dp))

      // 6. Bottom Thumb-Zone Bar: [Filter] [Search] [+] (never auto-focuses keyboard)
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box {
          FilledTonalIconButton(
            onClick = { filterMenuOpen = true },
            colors = IconButtonDefaults.filledTonalIconButtonColors(
              containerColor = if (filter != DrawerFilter.ALL) cs.secondaryContainer else cs.surfaceContainerHigh,
              contentColor = if (filter != DrawerFilter.ALL) cs.onSecondaryContainer else cs.onSurfaceVariant,
            ),
            modifier = Modifier
              .size(40.dp)
              .semantics { contentDescription = "Filter chats" },
          ) {
            Icon(KeelIcons.Filter, contentDescription = null, modifier = Modifier.size(18.dp))
          }
          if (filter != DrawerFilter.ALL) {
            Box(
              modifier = Modifier
                .align(Alignment.TopEnd)
                .offset(x = (-2).dp, y = 2.dp)
                .size(8.dp)
                .clip(CircleShape)
                .background(cs.primary),
            )
          }
          DropdownMenu(
            expanded = filterMenuOpen,
            onDismissRequest = { filterMenuOpen = false },
          ) {
            for (opt in DrawerFilter.entries) {
              DropdownMenuItem(
                text = {
                  Text(
                    text = if (filter == opt) "● ${opt.label}" else opt.label,
                    color = if (filter == opt) cs.primary else cs.onSurface,
                  )
                },
                onClick = {
                  filter = opt
                  filterMenuOpen = false
                },
              )
            }
          }
        }

        Surface(
          shape = CircleShape,
          color = cs.surfaceContainerHigh,
          modifier = Modifier
            .weight(1f)
            .clickable(enabled = !searchActive) { searchActive = true }
            .semantics { contentDescription = "Search repos or worktrees" },
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(
              KeelIcons.Search,
              contentDescription = null,
              tint = cs.onSurfaceVariant,
              modifier = Modifier.size(15.dp),
            )
            Spacer(Modifier.width(7.dp))
            Box(modifier = Modifier.weight(1f)) {
              if (!searchActive) {
                Text(
                  text = "Search ${sortedRepos.size} repos & chats…",
                  style = MaterialTheme.typography.bodySmall,
                  color = cs.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              } else {
                if (query.isEmpty()) {
                  Text(
                    text = "Search ${sortedRepos.size} repos & chats…",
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
                    .focusRequester(searchFocus)
                    .semantics { contentDescription = "Filter chats input" },
                )
              }
            }
            if (searchActive) {
              Icon(
                KeelIcons.Close,
                contentDescription = "Clear search",
                tint = cs.onSurfaceVariant,
                modifier = Modifier
                  .size(15.dp)
                  .clickable {
                    query = ""
                    searchActive = false
                    focusManager.clearFocus(force = true)
                  },
              )
            }
          }
        }

        FilledIconButton(
          onClick = { openNewWtDialog(null) },
          enabled = sortedRepos.isNotEmpty(),
          colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = cs.primary,
            contentColor = cs.onPrimary,
          ),
          modifier = Modifier
            .size(40.dp)
            .semantics { contentDescription = "New worktree" },
        ) {
          Icon(KeelIcons.Plus, contentDescription = null, modifier = Modifier.size(19.dp))
        }
      }
    }
  }

  val targetRepo = newWtRepo
  if (newWtOpen && targetRepo != null) {
    AlertDialog(
      onDismissRequest = { newWtOpen = false },
      title = { Text("New worktree") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Box {
            Surface(
              onClick = { wtRepoMenuOpen = true },
              shape = RoundedCornerShape(10.dp),
              color = cs.surfaceContainerHigh,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = targetRepo.name,
                  style = MaterialTheme.typography.bodyMedium,
                  color = cs.onSurface,
                  fontFamily = FontFamily.Monospace,
                  modifier = Modifier.weight(1f),
                )
                Icon(KeelIcons.ChevronDown, contentDescription = null, modifier = Modifier.size(15.dp))
              }
            }
            DropdownMenu(
              expanded = wtRepoMenuOpen,
              onDismissRequest = { wtRepoMenuOpen = false },
            ) {
              for (r in sortedRepos) {
                DropdownMenuItem(
                  text = { Text(r.name, fontFamily = FontFamily.Monospace) },
                  onClick = {
                    newWtRepo = r
                    wtBranchDraft = "feat-${state.worktreeSessionsForRepo(r.id).size + 1}"
                    wtRepoMenuOpen = false
                  },
                )
              }
            }
          }
          OutlinedTextField(
            value = wtBranchDraft,
            onValueChange = { wtBranchDraft = it },
            label = { Text("Branch / worktree name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
          )
        }
      },
      confirmButton = {
        Button(
          onClick = {
            val name = wtBranchDraft.trim()
            if (name.isNotEmpty()) {
              onCreateWorktree(targetRepo.id, name)
              newWtOpen = false
              onClose()
            }
          },
        ) {
          Text("Create")
        }
      },
      dismissButton = {
        TextButton(onClick = { newWtOpen = false }) {
          Text("Cancel")
        }
      },
    )
  }
}

@Composable
private fun SectionHeader(title: String, accent: Color? = null) {
  val cs = MaterialTheme.colorScheme
  Text(
    text = title,
    style = MaterialTheme.typography.labelSmall,
    color = accent ?: cs.onSurfaceVariant,
    modifier = Modifier.padding(start = 4.dp, top = 2.dp),
  )
}

@Composable
private fun PinnedMetaCard(
  metaSession: SessionRecordDto?,
  isActive: Boolean,
  onClick: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val metaUnread = if (isActive) 0 else (metaSession?.unreadCount ?: 0)
  val rel = formatRelativeTime(metaSession?.lastMessageAt)
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(14.dp),
    color = if (isActive) sem.amberContainer else cs.surfaceContainer,
    modifier = Modifier
      .fillMaxWidth()
      .semantics { contentDescription = "Drawer Meta Coordinator" },
  ) {
    Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(8.dp).clip(CircleShape).background(sem.amber))
        Spacer(Modifier.width(7.dp))
        Text(
          text = "Meta Coordinator",
          style = MaterialTheme.typography.labelLargeEmphasized,
          color = if (isActive) sem.onAmberContainer else cs.onSurface,
          modifier = Modifier.weight(1f),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (metaUnread > 0) {
          UnreadPill(metaUnread, isAmber = true)
        } else {
          Text(
            text = if (rel.isNotEmpty()) rel else (metaSession?.modelId?.ifBlank { "pi-durable" } ?: "pi-durable"),
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
          )
        }
      }
      val preview = metaSession?.lastMessagePreview
      if (!preview.isNullOrBlank()) {
        Spacer(Modifier.height(2.dp))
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

@Composable
private fun SessionStatusGlyph(
  status: String,
  unread: Int,
  hasDiff: Boolean,
  isDormant: Boolean,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  Box(modifier = Modifier.size(14.dp), contentAlignment = Alignment.Center) {
    when {
      status in WORKING_STATES -> CircularProgressIndicator(
        modifier = Modifier.size(11.dp),
        strokeWidth = 1.8.dp,
        color = sem.amber,
        trackColor = sem.amber.copy(alpha = 0.2f),
      )
      status == "waiting_approval" -> Box(
        modifier = Modifier.size(8.dp).clip(CircleShape).background(sem.amber),
      )
      status == "error" -> Box(
        modifier = Modifier.size(8.dp).clip(CircleShape).background(sem.danger),
      )
      isDormant -> Icon(
        KeelIcons.Moon,
        contentDescription = null,
        tint = cs.onSurfaceVariant.copy(alpha = 0.7f),
        modifier = Modifier.size(12.dp),
      )
      unread > 0 || hasDiff -> Box(
        modifier = Modifier.size(8.dp).clip(CircleShape).background(sem.emerald),
      )
      else -> Box(
        modifier = Modifier.size(7.dp).clip(CircleShape).background(cs.outline),
      )
    }
  }
}

@Composable
private fun ActiveSessionRow(
  sess: SessionRecordDto,
  selected: Boolean,
  onClick: () -> Unit,
  onDismissOrArchive: (() -> Unit)?,
) {
  val cs = MaterialTheme.colorScheme
  val isWt = !sess.worktreeBranch.isNullOrBlank()
  val unread = if (selected) 0 else (sess.unreadCount ?: 0)
  val title = if (isWt) "↳ ${sess.worktreeBranch}" else (sess.repoName ?: sess.title)
  val rel = formatRelativeTime(sess.lastMessageAt ?: sess.updatedAt)
  val subtitle = buildString {
    if (isWt && !sess.repoName.isNullOrBlank()) {
      append(sess.repoName)
      val pv = sess.lastMessagePreview ?: sess.statusText
      if (pv.isNotBlank()) append(" · $pv")
    } else {
      append(sess.lastMessagePreview ?: sess.statusText.ifBlank { sess.agentKind })
    }
  }
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(12.dp),
    color = if (selected) cs.primaryContainer else cs.surfaceContainer,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      SessionStatusGlyph(
        status = sess.status,
        unread = unread,
        hasDiff = !sess.diffSummary.isNullOrBlank(),
        isDormant = false,
      )
      Spacer(Modifier.width(8.dp))
      Column(modifier = Modifier.weight(1f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(
            text = title,
            style = MaterialTheme.typography.labelMediumEmphasized,
            color = if (selected) cs.onPrimaryContainer else cs.onSurface,
            fontFamily = FontFamily.Monospace,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (!sess.diffSummary.isNullOrBlank()) {
            Spacer(Modifier.width(6.dp))
            Text(
              text = sess.diffSummary,
              style = MaterialTheme.typography.labelSmall,
              color = cs.primary,
              fontFamily = FontFamily.Monospace,
              maxLines = 1,
            )
          }
        }
        Spacer(Modifier.height(1.dp))
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = cs.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(Modifier.width(6.dp))
      Column(horizontalAlignment = Alignment.End) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          if (unread > 0) {
            UnreadPill(unread, isAmber = sess.status == "waiting_approval")
          } else {
            Text(
              text = sess.agentKind,
              style = MaterialTheme.typography.labelSmall,
              color = cs.onSurfaceVariant,
              fontFamily = FontFamily.Monospace,
            )
          }
          if (onDismissOrArchive != null) {
            Spacer(Modifier.width(2.dp))
            Box(
              modifier = Modifier
                .size(20.dp)
                .clip(CircleShape)
                .clickable(onClick = onDismissOrArchive)
                .semantics {
                  contentDescription = if (isWt) "Close worktree" else "Dismiss chat"
                },
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                KeelIcons.Close,
                contentDescription = null,
                tint = cs.onSurfaceVariant,
                modifier = Modifier.size(11.dp),
              )
            }
          }
        }
        if (rel.isNotEmpty()) {
          Text(
            text = rel,
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant.copy(alpha = 0.8f),
          )
        }
      }
    }
  }
}

@Composable
private fun DormantRepoRow(
  repo: RepoRecordDto,
  onOpen: () -> Unit,
  onNewWorktree: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onOpen)
      .padding(horizontal = 6.dp, vertical = 6.dp)
      .semantics { contentDescription = "Open repo ${repo.name}" },
    verticalAlignment = Alignment.CenterVertically,
  ) {
    SessionStatusGlyph(status = "idle", unread = 0, hasDiff = false, isDormant = true)
    Spacer(Modifier.width(8.dp))
    Text(
      text = repo.name,
      style = MaterialTheme.typography.labelMedium,
      color = cs.onSurface,
      fontFamily = FontFamily.Monospace,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (!repo.branch.isNullOrBlank()) {
      Text(
        text = repo.branch,
        style = MaterialTheme.typography.labelSmall,
        color = cs.onSurfaceVariant,
        fontFamily = FontFamily.Monospace,
        maxLines = 1,
      )
      Spacer(Modifier.width(8.dp))
    }
    Surface(
      onClick = onNewWorktree,
      shape = CircleShape,
      color = cs.surfaceContainerHigh,
      modifier = Modifier.semantics { contentDescription = "New worktree in ${repo.name}" },
    ) {
      Text(
        text = "+ wt",
        style = MaterialTheme.typography.labelSmall,
        color = cs.primary,
        modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
      )
    }
  }
}

@Composable
private fun RepoTreeRow(
  title: String,
  sess: SessionRecordDto?,
  selected: Boolean,
  isDormant: Boolean,
  onClick: () -> Unit,
  onCloseSession: (() -> Unit)?,
) {
  val cs = MaterialTheme.colorScheme
  val unread = if (selected) 0 else (sess?.unreadCount ?: 0)
  val rel = formatRelativeTime(sess?.lastMessageAt ?: if (isDormant) null else sess?.updatedAt)
  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(10.dp),
    color = if (selected) cs.primaryContainer else cs.surfaceContainer,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      SessionStatusGlyph(
        status = sess?.status ?: "idle",
        unread = unread,
        hasDiff = !sess?.diffSummary.isNullOrBlank(),
        isDormant = isDormant,
      )
      Spacer(Modifier.width(7.dp))
      Text(
        text = title,
        style = MaterialTheme.typography.labelMediumEmphasized,
        color = if (selected) cs.onPrimaryContainer else cs.onSurface,
        fontFamily = FontFamily.Monospace,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      if (!sess?.diffSummary.isNullOrBlank()) {
        Spacer(Modifier.width(6.dp))
        Text(
          text = sess.diffSummary,
          style = MaterialTheme.typography.labelSmall,
          color = cs.primary,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          softWrap = false,
        )
        Spacer(Modifier.width(6.dp))
      }
      if (unread > 0) {
        UnreadPill(unread, isAmber = sess?.status == "waiting_approval")
      } else if (rel.isNotEmpty()) {
        Text(
          text = rel,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSurfaceVariant.copy(alpha = 0.8f),
        )
      }
      if (onCloseSession != null) {
        Spacer(Modifier.width(3.dp))
        Box(
          modifier = Modifier
            .size(20.dp)
            .clip(CircleShape)
            .clickable(onClick = onCloseSession)
            .semantics { contentDescription = "Close worktree" },
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            KeelIcons.Close,
            contentDescription = null,
            tint = cs.onSurfaceVariant,
            modifier = Modifier.size(11.dp),
          )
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
