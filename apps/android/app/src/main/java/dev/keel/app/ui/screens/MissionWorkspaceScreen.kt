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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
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
import dev.keel.app.data.DiffResultState
import dev.keel.app.protocol.BoardEntryDto
import dev.keel.app.protocol.ServerProjectionEventDto
import dev.keel.app.protocol.TaskCardProjectionDto
import dev.keel.app.protocol.TaskRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

@Composable
fun MissionWorkspaceScreen(
  rootTask: TaskRecordDto,
  workers: List<TaskRecordDto>,
  boardEntries: List<BoardEntryDto>,
  projection: TaskCardProjectionDto?,
  diffResult: DiffResultState? = null,
  lastShipResult: ServerProjectionEventDto.ShipResult? = null,
  initialSegment: String = "workers",
  onBack: () -> Unit,
  onSendMessage: (rootTaskId: String, toId: String, text: String) -> Unit,
  onOpenChat: (taskId: String) -> Unit = {},
  onInterruptTask: (taskId: String) -> Unit = {},
  onCancelTask: (String) -> Unit,
  onInspectChanges: (String) -> Unit,
  onSendFeedback: (filePath: String?, comment: String) -> Unit = { _, _ -> },
  onShip: (action: String, message: String?) -> Unit = { _, _ -> },
  onArchiveWorktree: () -> Unit = {},
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  var segment by remember { mutableStateOf(initialSegment) }
  var reply by remember { mutableStateOf("") }
  val mentionCandidates = workers.mapNotNull { it.assignedAgentId ?: it.adapterKind?.let { k -> "worker-$k" } }.distinct()
  var selectedTarget by remember(rootTask.id) { mutableStateOf("") }
  val targetAgent = selectedTarget.takeIf { it in mentionCandidates }
    ?: mentionCandidates.firstOrNull()
    ?: rootTask.assignedAgentId
    ?: rootTask.id
  val workerNoun = if (workers.size == 1) "worker" else "workers"

  Column(
    modifier = Modifier
      .fillMaxSize()
      .background(cs.background)
      .imePadding(),
  ) {
    // Borderless Editorial Header
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(64.dp)
        .padding(horizontal = 14.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      FilledTonalIconButton(
        onClick = onBack,
        colors = IconButtonDefaults.filledTonalIconButtonColors(
          containerColor = cs.surfaceContainerHigh,
          contentColor = cs.onSurface,
        ),
        modifier = Modifier
          .size(42.dp)
          .semantics { contentDescription = "Back" },
      ) {
        Icon(KeelIcons.Back, contentDescription = null, modifier = Modifier.size(18.dp))
      }
      Spacer(Modifier.width(12.dp))
      Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
        Text(
          text = rootTask.title,
          style = MaterialTheme.typography.titleLargeEmphasized,
          color = cs.onBackground,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = "${rootTask.id} · ${workers.size} $workerNoun",
          style = MaterialTheme.typography.labelMedium,
          color = cs.onSurfaceVariant,
          fontFamily = FontFamily.Monospace,
        )
      }
    }

    // Connected M3 Expressive 3-Way Segment Switcher
    val segments = listOf("workers" to "Workers", "board" to "Board", "changes" to "Changes")
    val segColors = ToggleButtonDefaults.tonalToggleButtonColors(
      containerColor = cs.surfaceContainerHigh,
      contentColor = cs.onSurfaceVariant,
      checkedContainerColor = cs.primary,
      checkedContentColor = cs.onPrimary,
    )
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 8.dp),
      horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
    ) {
      segments.forEachIndexed { idx, (key, label) ->
        val shapes = when (idx) {
          0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
          segments.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
          else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
        }
        TonalToggleButton(
          checked = segment == key,
          onCheckedChange = { checked ->
            if (checked) {
              segment = key
              if (key == "changes") {
                val focus = workers.firstOrNull()?.id ?: rootTask.id
                onInspectChanges(focus)
              }
            }
          },
          shapes = shapes,
          colors = segColors,
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
          modifier = Modifier
            .weight(1f)
            .semantics { contentDescription = "$label segment" },
        ) {
          Text(
            text = label,
            style = MaterialTheme.typography.labelLargeEmphasized,
            maxLines = 1,
            softWrap = false,
          )
        }
      }
    }

    Spacer(Modifier.height(4.dp))

    // Segment Content
    when (segment) {
      "workers" -> LazyColumn(
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        items(listOf(rootTask) + workers, key = { it.id }) { t ->
          val active = t.status != "done" && t.status != "failed" && t.status != "cancelled"
          val statusColor = when (t.status) {
            "done" -> sem.emerald
            "waiting_approval", "waiting_signal" -> sem.amber
            "failed", "cancelled" -> sem.danger
            else -> cs.primary
          }
          Surface(
            shape = RoundedCornerShape(22.dp),
            color = cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.padding(16.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              if (t.status == "running") {
                LoadingIndicator(
                  modifier = Modifier.size(22.dp),
                  color = cs.primary,
                )
              } else {
                Box(Modifier.size(9.dp).clip(CircleShape).background(statusColor))
              }
              Spacer(Modifier.width(12.dp))
              Column(modifier = Modifier.weight(1f)) {
                Text(t.title, style = MaterialTheme.typography.titleSmallEmphasized, color = cs.onSurface)
                Spacer(Modifier.height(2.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text(
                    text = t.adapterKind ?: "meta",
                    style = MaterialTheme.typography.labelSmallEmphasized,
                    color = cs.primary,
                    fontFamily = FontFamily.Monospace,
                  )
                  if (!t.workspaceRef.isNullOrBlank()) {
                    Text(
                      text = t.workspaceRef,
                      style = MaterialTheme.typography.labelSmall,
                      color = cs.onSurfaceVariant,
                      fontFamily = FontFamily.Monospace,
                    )
                  }
                }
                if (t.lod0Summary.isNotBlank()) {
                  Spacer(Modifier.height(4.dp))
                  Text(t.lod0Summary, style = MaterialTheme.typography.bodyMedium, color = cs.onSurfaceVariant)
                }
              }
              if (active && t.id != rootTask.id) {
                Spacer(Modifier.width(8.dp))
                Column(verticalArrangement = Arrangement.spacedBy(6.dp), horizontalAlignment = Alignment.End) {
                  Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    FilledTonalButton(
                      onClick = { onOpenChat(t.id) },
                      shape = CircleShape,
                      contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                      Text("Chat", style = MaterialTheme.typography.labelMedium)
                    }
                    FilledTonalButton(
                      onClick = { onInterruptTask(t.id) },
                      shape = CircleShape,
                      contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                      Text("Stop", style = MaterialTheme.typography.labelMedium)
                    }
                  }
                  FilledTonalButton(
                    onClick = { onCancelTask(t.id) },
                    shape = CircleShape,
                    colors = ButtonDefaults.filledTonalButtonColors(
                      containerColor = sem.dangerContainer,
                      contentColor = sem.danger,
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
                  ) {
                    Text("Cancel", style = MaterialTheme.typography.labelMediumEmphasized)
                  }
                }
              }
            }
          }
        }
      }

      "board" -> Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
        LazyColumn(
          modifier = Modifier.weight(1f).fillMaxWidth(),
          contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (boardEntries.isEmpty()) {
            item {
              Text(
                "No collaboration updates yet.",
                style = MaterialTheme.typography.bodyMedium,
                color = cs.onSurfaceVariant,
                modifier = Modifier.padding(top = 24.dp),
              )
            }
          } else {
            items(boardEntries, key = { it.id }) { entry ->
              Surface(
                shape = RoundedCornerShape(22.dp),
                color = cs.surfaceContainer,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Column(modifier = Modifier.padding(16.dp)) {
                  Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Text(
                      text = entry.authorId,
                      style = MaterialTheme.typography.labelMediumEmphasized,
                      color = cs.primary,
                      fontFamily = FontFamily.Monospace,
                    )
                    Surface(shape = CircleShape, color = cs.surfaceContainerHighest) {
                      Text(
                        text = entry.kind,
                        style = MaterialTheme.typography.labelSmall,
                        color = cs.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                      )
                    }
                    if (!entry.mentions.isNullOrEmpty()) {
                      Text(
                        text = entry.mentions.joinToString(" ") { "@$it" },
                        style = MaterialTheme.typography.labelMediumEmphasized,
                        color = sem.amber,
                      )
                    }
                  }
                  Spacer(Modifier.height(8.dp))
                  Text(entry.text, style = MaterialTheme.typography.bodyLarge, color = cs.onSurface)
                }
              }
            }
          }
        }

        // Tonal Board Composer with shape-morphing @mention quick pills
        Surface(
          color = cs.surfaceContainerLow,
          shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(
            modifier = Modifier
              .navigationBarsPadding()
              .padding(horizontal = 16.dp, vertical = 12.dp),
          ) {
            if (mentionCandidates.isNotEmpty()) {
              val pillShapes = ToggleButtonDefaults.shapes(
                shape = RoundedCornerShape(12.dp),
                checkedShape = CircleShape,
              )
              val pillColors = ToggleButtonDefaults.tonalToggleButtonColors(
                containerColor = cs.surfaceContainerHigh,
                contentColor = cs.onSurfaceVariant,
                checkedContainerColor = cs.secondaryContainer,
                checkedContentColor = cs.onSecondaryContainer,
              )
              Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(bottom = 10.dp),
              ) {
                for (ag in mentionCandidates) {
                  TonalToggleButton(
                    checked = targetAgent == ag,
                    onCheckedChange = { if (it) selectedTarget = ag },
                    shapes = pillShapes,
                    colors = pillColors,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                  ) {
                    Text("@$ag", style = MaterialTheme.typography.labelMediumEmphasized)
                  }
                }
              }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
              Surface(
                shape = CircleShape,
                color = cs.surfaceContainerLowest,
                modifier = Modifier.weight(1f),
              ) {
                Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                  if (reply.isEmpty()) {
                    Text(
                      text = "Direct @$targetAgent…",
                      style = MaterialTheme.typography.bodyMedium,
                      color = cs.onSurfaceVariant,
                    )
                  }
                  BasicTextField(
                    value = reply,
                    onValueChange = { reply = it },
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = cs.onSurface),
                    cursorBrush = SolidColor(cs.primary),
                    modifier = Modifier.fillMaxWidth(),
                  )
                }
              }
              Spacer(Modifier.width(8.dp))
              Button(
                onClick = {
                  if (reply.isNotBlank()) {
                    onSendMessage(rootTask.id, targetAgent, reply.trim())
                    reply = ""
                  }
                },
                shape = CircleShape,
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 11.dp),
              ) {
                Text("Send", style = MaterialTheme.typography.labelLargeEmphasized)
              }
            }
          }
        }
      }

      "changes" -> {
        var feedbackDraft by remember { mutableStateOf("") }
        var expandedFile by remember { mutableStateOf<String?>(null) }
        var commitMsg by remember { mutableStateOf("") }
        val files = diffResult?.files.orEmpty()
        val summary = diffResult?.summary ?: projection?.diffSummary
        val fallbackPatch = projection?.diffPatch

        Column(modifier = Modifier.weight(1f).fillMaxWidth()) {
          LazyColumn(
            modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            if (!summary.isNullOrBlank()) {
              item {
                Surface(
                  shape = RoundedCornerShape(16.dp),
                  color = cs.surfaceContainer,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Row(
                    modifier = Modifier.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Icon(KeelIcons.Branch, contentDescription = null, tint = sem.emerald, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                      text = summary,
                      style = MaterialTheme.typography.labelMedium,
                      color = cs.onSurface,
                      fontFamily = FontFamily.Monospace,
                    )
                  }
                }
              }
            }

            if (lastShipResult != null) {
              item {
                Surface(
                  shape = RoundedCornerShape(16.dp),
                  color = if (lastShipResult.ok) sem.emeraldContainer else sem.dangerContainer,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text(
                    text = "${lastShipResult.action}: ${lastShipResult.output}",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (lastShipResult.ok) sem.emerald else sem.danger,
                    modifier = Modifier.padding(12.dp),
                  )
                }
              }
            }

            if (files.isNotEmpty()) {
              items(files, key = { it.path }) { file ->
                val isOpen = expandedFile == file.path || files.size == 1
                Surface(
                  shape = RoundedCornerShape(18.dp),
                  color = cs.surfaceContainer,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column {
                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .clickable { expandedFile = if (isOpen && files.size > 1) null else file.path }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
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
                                .padding(horizontal = 12.dp, vertical = 1.dp),
                            )
                          }
                        }
                      }
                    }
                  }
                }
              }
            } else if (!fallbackPatch.isNullOrBlank()) {
              item {
                Surface(
                  shape = RoundedCornerShape(20.dp),
                  color = cs.surfaceContainerLowest,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Box(modifier = Modifier.horizontalScroll(rememberScrollState())) {
                    Column(modifier = Modifier.width(IntrinsicSize.Max).padding(vertical = 10.dp)) {
                      for (line in fallbackPatch.split("\n")) {
                        val (bg, fg) = when {
                          line.startsWith("+") && !line.startsWith("+++") -> sem.diffAddBg to sem.diffAddFg
                          line.startsWith("-") && !line.startsWith("---") -> sem.diffDelBg to sem.diffDelFg
                          line.startsWith("@@") -> cs.primaryContainer to cs.primary
                          else -> Color.Transparent to cs.onSurfaceVariant
                        }
                        Text(
                          text = line.ifEmpty { " " },
                          style = MaterialTheme.typography.labelMedium,
                          color = fg,
                          fontFamily = FontFamily.Monospace,
                          maxLines = 1,
                          softWrap = false,
                          modifier = Modifier.fillMaxWidth().background(bg).padding(horizontal = 12.dp, vertical = 2.dp),
                        )
                      }
                    }
                  }
                }
              }
            } else {
              item {
                Column(
                  modifier = Modifier.fillMaxWidth().padding(top = 48.dp),
                  horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                  Icon(KeelIcons.Branch, contentDescription = null, tint = cs.outline, modifier = Modifier.size(32.dp))
                  Spacer(Modifier.height(10.dp))
                  Text("No diff recorded yet", style = MaterialTheme.typography.titleSmallEmphasized, color = cs.onSurface)
                }
              }
            }
          }

          // Review Feedback + Ship Bar
          Surface(
            color = cs.surfaceContainerLow,
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(
              modifier = Modifier.navigationBarsPadding().padding(horizontal = 16.dp, vertical = 12.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Surface(shape = CircleShape, color = cs.surfaceContainerLowest, modifier = Modifier.weight(1f)) {
                  Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    if (feedbackDraft.isEmpty()) {
                      Text("Send review feedback to worker…", style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant)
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
                    }
                  },
                  shape = CircleShape,
                ) {
                  Text("Send", style = MaterialTheme.typography.labelMedium)
                }
              }
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                val shipPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp)
                FilledTonalButton(
                  onClick = { onShip("commit", commitMsg.trim().ifEmpty { null }) },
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
                  onClick = { onShip("pr", rootTask.title) },
                  shape = CircleShape,
                  contentPadding = shipPadding,
                  modifier = Modifier.weight(0.75f),
                ) {
                  Text("PR", style = MaterialTheme.typography.labelMedium, maxLines = 1, softWrap = false)
                }
                FilledTonalButton(
                  onClick = onArchiveWorktree,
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
    }
  }
}
