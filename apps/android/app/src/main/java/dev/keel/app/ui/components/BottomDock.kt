package dev.keel.app.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

/**
 * Always-visible chat composer for Keel's Chat-First Android ADE.
 * Stays open after send, shows dynamic @repo / slash chips when typed,
 * and morphs the right button between Voice (mic), Send (up arrow), and Stop.
 */
@Composable
fun KeelChatComposer(
  draft: String,
  placeholder: String,
  isBusy: Boolean,
  repos: List<RepoRecordDto>,
  recentRepoIds: Set<String>,
  canDiff: Boolean,
  onDraftChange: (String) -> Unit,
  onSendText: () -> Unit,
  onStartVoice: () -> Unit,
  onAbort: () -> Unit,
  onOpenModelConfig: () -> Unit,
  onOpenDiff: () -> Unit,
  onOpenMissions: () -> Unit,
  onCompactSession: () -> Unit,
  onNewSession: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  var actionsOpen by remember { mutableStateOf(false) }
  val focusRequester = remember { FocusRequester() }

  Surface(
    color = cs.background,
    modifier = modifier
      .fillMaxWidth()
      .imePadding()
      .navigationBarsPadding(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      // Dynamic slash command chips
      if (draft.startsWith("/")) {
        val quick = listOf("/model", "/diff", "/missions", "/new", "/compact", "/meta")
          .filter { draft.trim() == "/" || it.startsWith(draft.trim().lowercase()) }
        if (quick.isNotEmpty()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            for (cmd in quick) {
              Surface(
                onClick = {
                  onDraftChange("$cmd")
                  onSendText()
                },
                shape = CircleShape,
                color = cs.secondaryContainer,
              ) {
                Text(
                  text = cmd,
                  style = MaterialTheme.typography.labelMedium,
                  color = cs.onSecondaryContainer,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
              }
            }
          }
        }
      } else {
        // Dynamic @repo mention chips — prioritized (@meta, active/recent repos first, capped at 12)
        val atMatch = Regex("(?:^|\\s)(@([^\\s]*))$").find(draft)
        if (atMatch != null) {
          val token = atMatch.groupValues[1]
          val query = atMatch.groupValues[2].lowercase()
          val orderedRepos = remember(repos, recentRepoIds) {
            repos.sortedWith(
              compareByDescending<RepoRecordDto> { it.active }
                .thenByDescending { it.id in recentRepoIds }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
            )
          }
          val chips = buildList {
            if (query.isEmpty() || "meta".contains(query)) add("@meta")
            for (r in orderedRepos) {
              val matches = query.isEmpty() ||
                r.name.lowercase().contains(query) ||
                (r.aliases?.any { it.lowercase().contains(query) } == true)
              if (matches) add("@${r.name}")
              if (size >= 12) break
            }
          }
          if (chips.isNotEmpty()) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              for (chip in chips) {
                Surface(
                  onClick = {
                    val replaceAt = draft.length - token.length
                    onDraftChange(draft.substring(0, replaceAt) + "$chip ")
                    runCatching { focusRequester.requestFocus() }
                  },
                  shape = CircleShape,
                  color = if (chip == "@meta") sem.amberContainer else cs.primaryContainer,
                ) {
                  Text(
                    text = chip,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (chip == "@meta") sem.onAmberContainer else cs.onPrimaryContainer,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                  )
                }
              }
            }
          }
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box {
          FilledTonalIconButton(
            onClick = { actionsOpen = true },
            colors = IconButtonDefaults.filledTonalIconButtonColors(
              containerColor = cs.surfaceContainerHigh,
              contentColor = cs.onSurface,
            ),
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Quick actions" },
          ) {
            Icon(KeelIcons.Plus, contentDescription = null, modifier = Modifier.size(20.dp))
          }
          DropdownMenu(
            expanded = actionsOpen,
            onDismissRequest = { actionsOpen = false },
          ) {
            DropdownMenuItem(
              text = { Text("Model & Effort") },
              onClick = {
                actionsOpen = false
                onOpenModelConfig()
              },
            )
            if (canDiff) {
              DropdownMenuItem(
                text = { Text("Diff & Ship") },
                onClick = {
                  actionsOpen = false
                  onOpenDiff()
                },
              )
            }
            DropdownMenuItem(
              text = { Text("Mention @repo") },
              onClick = {
                actionsOpen = false
                val prefix = if (draft.isEmpty() || draft.endsWith(" ")) draft else "$draft "
                onDraftChange("$prefix@")
                runCatching { focusRequester.requestFocus() }
              },
            )
            DropdownMenuItem(
              text = { Text("Missions & Activity") },
              onClick = {
                actionsOpen = false
                onOpenMissions()
              },
            )
            HorizontalDivider()
            DropdownMenuItem(
              text = { Text("Compact session") },
              onClick = {
                actionsOpen = false
                onCompactSession()
              },
            )
            DropdownMenuItem(
              text = { Text("New session") },
              onClick = {
                actionsOpen = false
                onNewSession()
              },
            )
          }
        }

        Surface(
          shape = CircleShape,
          color = cs.surfaceContainerHigh,
          modifier = Modifier.weight(1f),
        ) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 16.dp, vertical = 12.dp),
            contentAlignment = Alignment.CenterStart,
          ) {
            if (draft.isEmpty()) {
              Text(
                text = placeholder,
                style = MaterialTheme.typography.bodyLarge,
                color = cs.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            BasicTextField(
              value = draft,
              onValueChange = onDraftChange,
              textStyle = MaterialTheme.typography.bodyLarge.copy(color = cs.onSurface),
              cursorBrush = SolidColor(cs.primary),
              keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
              keyboardActions = KeyboardActions(
                onSend = {
                  if (draft.isNotBlank()) onSendText()
                },
              ),
              maxLines = 4,
              modifier = Modifier
                .fillMaxWidth()
                .focusRequester(focusRequester)
                .semantics { contentDescription = "Message input" },
            )
          }
        }

        when {
          draft.isNotBlank() -> Surface(
            onClick = onSendText,
            shape = CircleShape,
            color = cs.primary,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Send message" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.Send, contentDescription = null, tint = cs.onPrimary, modifier = Modifier.size(19.dp))
            }
          }
          isBusy -> Surface(
            onClick = onAbort,
            shape = CircleShape,
            color = sem.dangerContainer,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Stop agent" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.Stop, contentDescription = null, tint = sem.danger, modifier = Modifier.size(18.dp))
            }
          }
          else -> Surface(
            onClick = onStartVoice,
            shape = CircleShape,
            color = cs.primary,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Tap to speak" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.Mic, contentDescription = null, tint = cs.onPrimary, modifier = Modifier.size(20.dp))
            }
          }
        }
      }
    }
  }
}
