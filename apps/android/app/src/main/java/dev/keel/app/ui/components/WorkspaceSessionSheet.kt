package dev.keel.app.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.PathCompletionDto
import dev.keel.app.protocol.AgentRuntimeInfoDto
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.protocol.SessionRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import kotlinx.coroutines.delay

/**
 * 1-tap Material 3 sheet for switching sessions/agents, launching new repo
 * or isolated worktree sessions, and managing imported git repositories.
 */
@Composable
fun WorkspaceSessionSheet(
  workspaceDir: String?,
  activeSessionId: String,
  sessions: List<SessionRecordDto>,
  repos: List<RepoRecordDto>,
  agents: List<AgentRuntimeInfoDto>,
  defaultAgent: String,
  onSelectSession: (String) -> Unit,
  onCloseSession: (sessionId: String, removeWorktree: Boolean) -> Unit,
  onCreateSession: (agentKind: String, repoIdOrPath: String?, useWorktree: Boolean, worktreeName: String?, prompt: String?) -> Unit,
  onOpenRepo: (String) -> Unit,
  onImportRepo: (String) -> Unit,
  onRemoveRepo: (String) -> Unit,
  onCompletePath: suspend (String) -> List<PathCompletionDto> = { emptyList() },
  onDismiss: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  var selectedAgent by remember { mutableStateOf(defaultAgent) }
  var useWorktree by remember { mutableStateOf(true) }
  var wtName by remember { mutableStateOf("") }
  var taskPrompt by remember { mutableStateOf("") }
  var repoInput by remember { mutableStateOf("") }
  val activeRepo = repos.firstOrNull { it.active }

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = cs.surfaceContainerLow,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .verticalScroll(rememberScrollState())
        .navigationBarsPadding()
        .padding(horizontal = 20.dp)
        .padding(bottom = 24.dp),
    ) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          text = "Workspace & Sessions",
          style = MaterialTheme.typography.titleLargeEmphasized,
          color = cs.onSurface,
          modifier = Modifier.weight(1f),
        )
        FilledTonalIconButton(
          onClick = onDismiss,
          colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = cs.surfaceContainerHighest,
            contentColor = cs.onSurfaceVariant,
          ),
          modifier = Modifier.size(36.dp),
        ) {
          Icon(KeelIcons.Close, contentDescription = "Close", modifier = Modifier.size(16.dp))
        }
      }

      Spacer(Modifier.height(16.dp))
      Text("ACTIVE SESSIONS", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (sess in sessions) {
          val isCurrent = sess.id == activeSessionId
          Surface(
            onClick = {
              onSelectSession(sess.id)
              onDismiss()
            },
            shape = RoundedCornerShape(18.dp),
            color = if (isCurrent) cs.primaryContainer else cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Box(
                modifier = Modifier
                  .size(8.dp)
                  .clip(CircleShape)
                  .background(
                    when {
                      isCurrent -> cs.primary
                      sess.status == "running" || sess.status == "working" -> sem.emerald
                      sess.status == "waiting_approval" -> sem.amber
                      else -> cs.outline
                    },
                  ),
              )
              Spacer(Modifier.width(10.dp))
              Column(modifier = Modifier.weight(1f)) {
                Text(
                  text = sess.title,
                  style = MaterialTheme.typography.titleSmallEmphasized,
                  color = if (isCurrent) cs.onPrimaryContainer else cs.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(
                  text = listOfNotNull(sess.agentKind, sess.modelId, sess.worktreeBranch).joinToString(" · "),
                  style = MaterialTheme.typography.labelSmall,
                  color = if (isCurrent) cs.onPrimaryContainer.copy(alpha = 0.8f) else cs.onSurfaceVariant,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              if (sess.id != "meta") {
                Box(
                  modifier = Modifier
                    .size(30.dp)
                    .clip(CircleShape)
                    .clickable { onCloseSession(sess.id, sess.worktreePath != null) },
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(KeelIcons.Close, contentDescription = "Close session", tint = cs.onSurfaceVariant, modifier = Modifier.size(14.dp))
                }
              }
            }
          }
        }
      }

      Spacer(Modifier.height(20.dp))
      Text("LAUNCH AGENT / WORKTREE", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      Surface(
        shape = RoundedCornerShape(20.dp),
        color = cs.surfaceContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          val agentOptions = if (agents.isNotEmpty()) agents.map { it.kind } else listOf("agy", "pi")
          val colors = ToggleButtonDefaults.tonalToggleButtonColors(
            containerColor = cs.surfaceContainerHigh,
            contentColor = cs.onSurfaceVariant,
            checkedContainerColor = cs.primary,
            checkedContentColor = cs.onPrimary,
          )
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
          ) {
            agentOptions.forEachIndexed { idx, kind ->
              val shapes = when {
                agentOptions.size == 1 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                idx == 0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
                idx == agentOptions.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
                else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
              }
              TonalToggleButton(
                checked = selectedAgent == kind,
                onCheckedChange = { if (it) selectedAgent = kind },
                shapes = shapes,
                colors = colors,
                modifier = Modifier.weight(1f),
              ) {
                Text(kind, style = MaterialTheme.typography.labelLarge)
              }
            }
          }
          Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text(
              text = "Isolated git worktree",
              style = MaterialTheme.typography.bodyMedium,
              color = cs.onSurface,
              modifier = Modifier.weight(1f),
            )
            Switch(checked = useWorktree, onCheckedChange = { useWorktree = it })
          }
          if (useWorktree) {
            OutlinedTextField(
              value = wtName,
              onValueChange = { wtName = it },
              placeholder = { Text("Branch name (e.g. fix-auth)", style = MaterialTheme.typography.labelMedium) },
              singleLine = true,
              shape = RoundedCornerShape(14.dp),
              modifier = Modifier.fillMaxWidth(),
            )
          }
          OutlinedTextField(
            value = taskPrompt,
            onValueChange = { taskPrompt = it },
            placeholder = { Text("Optional initial task prompt…", style = MaterialTheme.typography.labelMedium) },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
            modifier = Modifier.fillMaxWidth(),
          )
          Button(
            onClick = {
              onCreateSession(
                selectedAgent,
                activeRepo?.id,
                useWorktree,
                wtName.trim().ifEmpty { null },
                taskPrompt.trim().ifEmpty { null },
              )
              wtName = ""
              taskPrompt = ""
              onDismiss()
            },
            shape = CircleShape,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text(
              text = if (useWorktree) "Launch Worktree ($selectedAgent)" else "Open $selectedAgent Session",
              style = MaterialTheme.typography.labelLargeEmphasized,
            )
          }
        }
      }

      Spacer(Modifier.height(20.dp))
      Text("REPOSITORIES", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      if (!workspaceDir.isNullOrBlank()) {
        Text(
          text = workspaceDir,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSurfaceVariant,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(Modifier.height(8.dp))
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (repo in repos) {
          Surface(
            onClick = { onOpenRepo(repo.id) },
            shape = RoundedCornerShape(16.dp),
            color = if (repo.active) cs.surfaceContainerHigh else cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Box(
                modifier = Modifier
                  .size(8.dp)
                  .clip(CircleShape)
                  .background(if (repo.active) sem.emerald else cs.outline),
              )
              Spacer(Modifier.width(10.dp))
              Column(modifier = Modifier.weight(1f)) {
                Text(
                  text = if (repo.branch != null) "${repo.name} · ${repo.branch}" else repo.name,
                  style = MaterialTheme.typography.titleSmallEmphasized,
                  color = cs.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(
                  text = repo.path,
                  style = MaterialTheme.typography.labelSmall,
                  color = cs.onSurfaceVariant,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              Box(
                modifier = Modifier
                  .size(30.dp)
                  .clip(CircleShape)
                  .clickable { onRemoveRepo(repo.id) },
                contentAlignment = Alignment.Center,
              ) {
                Icon(KeelIcons.Close, contentDescription = "Remove repo", tint = cs.onSurfaceVariant, modifier = Modifier.size(14.dp))
              }
            }
          }
        }
      }
      Spacer(Modifier.height(10.dp))
      var suggestions by remember { mutableStateOf<List<PathCompletionDto>>(emptyList()) }
      LaunchedEffect(repoInput, workspaceDir) {
        delay(180)
        suggestions = onCompletePath(repoInput.ifBlank { workspaceDir ?: "" }).take(5)
      }
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedTextField(
          value = repoInput,
          onValueChange = { repoInput = it },
          placeholder = { Text("/path/to/repo", style = MaterialTheme.typography.labelMedium) },
          singleLine = true,
          shape = RoundedCornerShape(14.dp),
          modifier = Modifier.weight(1f),
        )
        FilledTonalButton(
          onClick = {
            val trimmed = repoInput.trim()
            if (trimmed.isNotEmpty()) {
              onImportRepo(trimmed)
              repoInput = ""
            }
          },
          shape = CircleShape,
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        ) {
          Text("Import", style = MaterialTheme.typography.labelLarge)
        }
      }
      if (suggestions.isNotEmpty()) {
        Spacer(Modifier.height(6.dp))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
          for (s in suggestions) {
            Surface(
              onClick = {
                repoInput = if (s.isGit) s.displayPath else "${s.displayPath}/"
              },
              shape = RoundedCornerShape(12.dp),
              color = cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  text = "${s.name}/",
                  style = MaterialTheme.typography.labelMedium,
                  color = cs.onSurface,
                  fontFamily = FontFamily.Monospace,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                if (s.isGit) {
                  Surface(shape = CircleShape, color = cs.primaryContainer) {
                    Text(
                      text = "git",
                      style = MaterialTheme.typography.labelSmall,
                      color = cs.onPrimaryContainer,
                      modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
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
