package dev.keel.app.ui.components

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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.DiffResultState
import dev.keel.app.protocol.ServerProjectionEventDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

/**
 * Standalone diff & ship sheet for ANY `#main` or worktree chat —
 * works without requiring a multi-worker Mission.
 */
@Composable
fun SessionDiffSheet(
  sessionId: String,
  title: String,
  isWorktree: Boolean,
  diffResult: DiffResultState?,
  lastShipResult: ServerProjectionEventDto.ShipResult?,
  onSendFeedback: (filePath: String?, comment: String) -> Unit,
  onShip: (action: String, message: String?) -> Unit,
  onArchiveWorktree: () -> Unit,
  onDismiss: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  var expandedFile by remember(sessionId) { mutableStateOf<String?>(null) }
  var feedbackDraft by remember(sessionId) { mutableStateOf("") }

  val matchesSession = diffResult != null && diffResult.sessionId == sessionId
  val files = if (matchesSession) diffResult!!.files else emptyList()
  val summary = if (matchesSession) diffResult!!.summary else null

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = cs.surfaceContainerLow,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .imePadding()
        .navigationBarsPadding()
        .padding(horizontal = 18.dp)
        .padding(bottom = 18.dp),
    ) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f)) {
          Text(
            text = "Diff · $title",
            style = MaterialTheme.typography.titleLargeEmphasized,
            color = cs.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (!summary.isNullOrBlank()) {
            Text(
              text = summary,
              style = MaterialTheme.typography.labelSmall,
              color = cs.onSurfaceVariant,
              fontFamily = FontFamily.Monospace,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        Spacer(Modifier.width(8.dp))
        FilledTonalIconButton(
          onClick = onDismiss,
          colors = IconButtonDefaults.filledTonalIconButtonColors(
            containerColor = cs.surfaceContainerHighest,
            contentColor = cs.onSurfaceVariant,
          ),
          modifier = Modifier
            .size(36.dp)
            .semantics { contentDescription = "Close diff" },
        ) {
          Icon(KeelIcons.Close, contentDescription = null, modifier = Modifier.size(16.dp))
        }
      }

      Spacer(Modifier.height(12.dp))

      if (lastShipResult != null && lastShipResult.sessionId == sessionId) {
        val offerArchive = lastShipResult.ok && isWorktree && (lastShipResult.action == "pr" || lastShipResult.action == "push")
        Surface(
          shape = RoundedCornerShape(14.dp),
          color = if (lastShipResult.ok) sem.emeraldContainer else sem.dangerContainer,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(modifier = Modifier.padding(12.dp)) {
            Text(
              text = "${lastShipResult.action}: ${lastShipResult.output}",
              style = MaterialTheme.typography.labelMedium,
              color = if (lastShipResult.ok) sem.emerald else sem.danger,
            )
            if (offerArchive) {
              Spacer(Modifier.height(8.dp))
              FilledTonalButton(
                onClick = {
                  onArchiveWorktree()
                  onDismiss()
                },
                shape = CircleShape,
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                colors = ButtonDefaults.filledTonalButtonColors(
                  containerColor = cs.surfaceContainerHigh,
                  contentColor = sem.onEmeraldContainer,
                ),
                modifier = Modifier.height(32.dp),
              ) {
                Text(
                  text = "Archive worktree",
                  style = MaterialTheme.typography.labelSmall,
                  maxLines = 1,
                  softWrap = false,
                )
              }
            }
          }
        }
        Spacer(Modifier.height(10.dp))
      }

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 120.dp, max = 380.dp)
          .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        when {
          !matchesSession -> Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 36.dp),
            horizontalArrangement = Arrangement.Center,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            LoadingIndicator(modifier = Modifier.size(22.dp), color = cs.primary)
            Spacer(Modifier.width(10.dp))
            Text("Loading git diff…", style = MaterialTheme.typography.bodyMedium, color = cs.onSurfaceVariant)
          }
          files.isEmpty() -> Column(
            modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Icon(KeelIcons.Check, contentDescription = null, tint = sem.emerald, modifier = Modifier.size(28.dp))
            Spacer(Modifier.height(8.dp))
            Text(
              text = "Working tree clean — no uncommitted changes",
              style = MaterialTheme.typography.bodyMedium,
              color = cs.onSurfaceVariant,
            )
          }
          else -> for (file in files) {
            val isOpen = expandedFile == file.path || files.size == 1
            Surface(
              shape = RoundedCornerShape(16.dp),
              color = cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expandedFile = if (isOpen && files.size > 1) null else file.path }
                    .padding(horizontal = 14.dp, vertical = 11.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(
                    text = file.path,
                    style = MaterialTheme.typography.labelMedium,
                    color = cs.onSurface,
                    fontFamily = FontFamily.Monospace,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                  )
                  Spacer(Modifier.width(8.dp))
                  Text(
                    text = "+${file.added} -${file.removed}",
                    style = MaterialTheme.typography.labelSmall,
                    color = sem.emerald,
                    fontFamily = FontFamily.Monospace,
                  )
                }
                if (isOpen && file.patch.isNotBlank()) {
                  Box(
                    modifier = Modifier
                      .fillMaxWidth()
                      .background(cs.surfaceContainerLowest)
                      .horizontalScroll(rememberScrollState()),
                  ) {
                    Column(modifier = Modifier.width(IntrinsicSize.Max).padding(vertical = 8.dp)) {
                      for (line in file.patch.split("\n")) {
                        val (bg, fg) = when {
                          line.startsWith("+") && !line.startsWith("+++") -> sem.diffAddBg to sem.diffAddFg
                          line.startsWith("-") && !line.startsWith("---") -> sem.diffDelBg to sem.diffDelFg
                          line.startsWith("@@") -> cs.primaryContainer to cs.primary
                          else -> Color.Transparent to cs.onSurfaceVariant
                        }
                        Text(
                          text = line.ifEmpty { " " },
                          style = MaterialTheme.typography.labelSmall,
                          color = fg,
                          fontFamily = FontFamily.Monospace,
                          maxLines = 1,
                          softWrap = false,
                          modifier = Modifier
                            .fillMaxWidth()
                            .background(bg)
                            .padding(start = 12.dp, end = 18.dp, top = 1.dp, bottom = 1.dp),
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

      Spacer(Modifier.height(12.dp))
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Surface(
          shape = CircleShape,
          color = cs.surfaceContainerLowest,
          modifier = Modifier.weight(1f),
        ) {
          Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
            if (feedbackDraft.isEmpty()) {
              Text(
                text = "Send review feedback to agent…",
                style = MaterialTheme.typography.bodySmall,
                color = cs.onSurfaceVariant,
              )
            }
            BasicTextField(
              value = feedbackDraft,
              onValueChange = { feedbackDraft = it },
              textStyle = MaterialTheme.typography.bodySmall.copy(color = cs.onSurface),
              cursorBrush = SolidColor(cs.primary),
              modifier = Modifier.fillMaxWidth(),
            )
          }
        }
        FilledTonalButton(
          onClick = {
            val trimmed = feedbackDraft.trim()
            if (trimmed.isNotEmpty()) {
              onSendFeedback(expandedFile ?: files.firstOrNull()?.path, trimmed)
              feedbackDraft = ""
              onDismiss()
            }
          },
          shape = CircleShape,
          contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
        ) {
          Text("Send", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
        }
      }

      Spacer(Modifier.height(10.dp))
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
        val shipPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp)
        FilledTonalButton(
          onClick = { onShip("commit", null) },
          shape = CircleShape,
          contentPadding = shipPadding,
          modifier = Modifier.weight(1.15f),
        ) {
          Text("Commit", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
        }
        FilledTonalButton(
          onClick = { onShip("push", null) },
          shape = CircleShape,
          contentPadding = shipPadding,
          modifier = Modifier.weight(0.9f),
        ) {
          Text("Push", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
        }
        FilledTonalButton(
          onClick = { onShip("pr", title) },
          shape = CircleShape,
          contentPadding = shipPadding,
          modifier = Modifier.weight(0.75f),
        ) {
          Text("PR", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
        }
        if (isWorktree) {
          FilledTonalButton(
            onClick = {
              onArchiveWorktree()
              onDismiss()
            },
            shape = CircleShape,
            contentPadding = shipPadding,
            colors = ButtonDefaults.filledTonalButtonColors(
              containerColor = sem.dangerContainer,
              contentColor = sem.danger,
            ),
            modifier = Modifier.weight(1.15f),
          ) {
            Text("Archive", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
          }
        }
      }
    }
  }
}
