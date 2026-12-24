package dev.keel.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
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
import dev.keel.app.protocol.ApprovalRequestDto
import dev.keel.app.protocol.BoardEntryDto
import dev.keel.app.protocol.TaskRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

data class MissionGroup(
  val root: TaskRecordDto,
  val workers: List<TaskRecordDto>,
  val latestBoard: BoardEntryDto?,
  val hasPendingApproval: Boolean,
) {
  val isDone: Boolean
    get() = (listOf(root) + workers).all {
      it.status == "done" || it.status == "failed" || it.status == "cancelled"
    }
}

private fun groupMissions(state: KeelUiState): List<MissionGroup> {
  val all = state.tasks.values
  if (all.isEmpty()) return emptyList()
  val pendingTaskIds = state.pendingApprovals.mapNotNull { it.taskId }.toSet()
  val byRoot = all.groupBy { it.rootTaskId }
  return byRoot.entries.mapNotNull { (rootId, items) ->
    val root = items.firstOrNull { it.id == rootId } ?: items.minByOrNull { it.createdAt } ?: return@mapNotNull null
    val workers = items.filter { it.id != root.id }.sortedBy { it.createdAt }
    val latestBoard = state.boardEntries.lastOrNull { it.rootTaskId == rootId }
    val hasApr = items.any { it.id in pendingTaskIds || it.status == "waiting_approval" }
    MissionGroup(root = root, workers = workers, latestBoard = latestBoard, hasPendingApproval = hasApr)
  }.sortedWith(compareBy<MissionGroup> { it.isDone }.thenByDescending { it.hasPendingApproval }.thenByDescending { it.root.updatedAt })
}

@Composable
fun NowScreen(
  state: KeelUiState,
  onApprove: (String) -> Unit,
  onDeny: (String) -> Unit,
  onInspectMission: (rootTaskId: String, focusTaskId: String?) -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val groups = groupMissions(state)
  val activeGroups = groups.filter { !it.isDone }
  val doneGroups = groups.filter { it.isDone }
  val pending = state.pendingApprovals
  val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

  LazyColumn(
    modifier = modifier.fillMaxSize().background(cs.background),
    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 128.dp + navBottom),
    verticalArrangement = Arrangement.spacedBy(14.dp),
  ) {
    // 1. Needs Your Decision (Top Priority Triage)
    if (pending.isNotEmpty()) {
      item(key = "hdr-decision") {
        SectionHeader(
          text = "NEEDS YOUR DECISION",
          badge = pending.size.toString(),
          badgeBg = sem.amberContainer,
          badgeFg = sem.amber,
        )
      }
      items(pending, key = { "apr-${it.id}" }) { apr ->
        DecisionCard(
          approval = apr,
          onApprove = { onApprove(apr.id) },
          onDeny = { onDeny(apr.id) },
          onInspect = {
            val rootId = apr.taskId?.let { state.tasks[it]?.rootTaskId } ?: activeGroups.firstOrNull()?.root?.id
            if (rootId != null) onInspectMission(rootId, apr.taskId)
          },
        )
      }
    } else {
      item(key = "pulse-ok") {
        PulseClearBanner(
          activeWorkers = activeGroups.sumOf { it.workers.size.coerceAtLeast(1) },
          machine = state.machine,
        )
      }
    }

    // 2. Active Missions (Grouped by rootTaskId — zero flat-card sprawl)
    if (activeGroups.isNotEmpty()) {
      item(key = "hdr-active") {
        Spacer(Modifier.height(4.dp))
        SectionHeader(
          text = "ACTIVE MISSIONS",
          badge = activeGroups.size.toString(),
          badgeBg = cs.primaryContainer,
          badgeFg = cs.onPrimaryContainer,
        )
      }
      items(activeGroups, key = { "m-${it.root.id}" }) { group ->
        MissionCard(
          group = group,
          onClick = { onInspectMission(group.root.id, null) },
        )
      }
    }

    // 3. Completed Missions
    if (doneGroups.isNotEmpty()) {
      item(key = "hdr-done") {
        Spacer(Modifier.height(4.dp))
        SectionHeader(
          text = "COMPLETED",
          badge = doneGroups.size.toString(),
          badgeBg = sem.emeraldContainer,
          badgeFg = sem.emerald,
        )
      }
      items(doneGroups, key = { "d-${it.root.id}" }) { group ->
        MissionCard(
          group = group,
          onClick = { onInspectMission(group.root.id, null) },
        )
      }
    }

    if (pending.isEmpty() && groups.isEmpty()) {
      item(key = "empty-now") {
        Column(
          modifier = Modifier.fillMaxWidth().padding(top = 72.dp, start = 20.dp, end = 20.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
        ) {
          Box(
            modifier = Modifier
              .size(72.dp)
              .clip(MaterialShapes.Cookie9Sided.toShape())
              .background(cs.surfaceContainerHigh),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              KeelIcons.KeelMark,
              contentDescription = null,
              tint = cs.primary,
              modifier = Modifier.size(30.dp),
            )
          }
          Spacer(Modifier.height(18.dp))
          Text("Quiet bridge", style = MaterialTheme.typography.titleLargeEmphasized, color = cs.onBackground)
          Spacer(Modifier.height(6.dp))
          Text(
            text = "Tap the mic button below to dispatch workers across your PC.",
            style = MaterialTheme.typography.bodyMedium,
            color = cs.onSurfaceVariant,
          )
        }
      }
    }
  }
}

@Composable
private fun SectionHeader(text: String, badge: String, badgeBg: Color, badgeFg: Color) {
  val cs = MaterialTheme.colorScheme
  Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 4.dp)) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmallEmphasized,
      color = cs.onSurfaceVariant,
    )
    Spacer(Modifier.width(8.dp))
    Surface(shape = CircleShape, color = badgeBg) {
      Text(
        text = badge,
        style = MaterialTheme.typography.labelSmallEmphasized,
        color = badgeFg,
        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
      )
    }
  }
}

@Composable
private fun PulseClearBanner(activeWorkers: Int, machine: String) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  Surface(
    shape = RoundedCornerShape(24.dp),
    color = cs.surfaceContainerLow,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(
        modifier = Modifier
          .size(42.dp)
          .clip(MaterialShapes.Sunny.toShape())
          .background(sem.emeraldContainer),
        contentAlignment = Alignment.Center,
      ) {
        Icon(KeelIcons.Check, contentDescription = null, tint = sem.emerald, modifier = Modifier.size(19.dp))
      }
      Spacer(Modifier.width(14.dp))
      Column(modifier = Modifier.weight(1f)) {
        Text("All clear", style = MaterialTheme.typography.titleMediumEmphasized, color = cs.onSurface)
        Text(
          text = when (activeWorkers) {
            0 -> "Standing by on $machine"
            1 -> "1 worker running on $machine"
            else -> "$activeWorkers workers running on $machine"
          },
          style = MaterialTheme.typography.bodyMedium,
          color = cs.onSurfaceVariant,
        )
      }
      if (activeWorkers > 0) {
        LoadingIndicator(
          modifier = Modifier.size(26.dp),
          color = cs.primary,
        )
      }
    }
  }
}

@Composable
private fun DecisionCard(
  approval: ApprovalRequestDto,
  onApprove: () -> Unit,
  onDeny: () -> Unit,
  onInspect: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current

  Surface(
    shape = RoundedCornerShape(28.dp),
    color = cs.surfaceContainerHigh,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(modifier = Modifier.padding(16.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(MaterialShapes.Cookie7Sided.toShape())
            .background(sem.amberContainer),
          contentAlignment = Alignment.Center,
        ) {
          Icon(KeelIcons.Shield, contentDescription = null, tint = sem.amber, modifier = Modifier.size(17.dp))
        }
        Spacer(Modifier.width(10.dp))
        Text(
          text = "${approval.agentId ?: "meta"} · ${approval.toolName}",
          style = MaterialTheme.typography.labelMediumEmphasized,
          color = sem.amber,
          fontFamily = FontFamily.Monospace,
        )
      }

      Spacer(Modifier.height(12.dp))
      Text(
        text = approval.actionSummary,
        style = MaterialTheme.typography.titleMediumEmphasized,
        color = cs.onSurface,
      )

      if (approval.payloadPreview.isNotBlank()) {
        Spacer(Modifier.height(10.dp))
        Surface(
          shape = RoundedCornerShape(16.dp),
          color = cs.surfaceContainerLowest,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(
            text = approval.payloadPreview,
            style = MaterialTheme.typography.labelMedium,
            color = sem.cyan,
            fontFamily = FontFamily.Monospace,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
          )
        }
      }

      Spacer(Modifier.height(14.dp))
      // Connected Material 3 Expressive ButtonGroup action row
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        Button(
          onClick = onApprove,
          shape = ButtonGroupDefaults.connectedLeadingButtonShape,
          colors = ButtonDefaults.buttonColors(
            containerColor = cs.primary,
            contentColor = cs.onPrimary,
          ),
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 11.dp),
          modifier = Modifier
            .weight(1.25f)
            .semantics { contentDescription = "Approve decision" },
        ) {
          Text("Approve", style = MaterialTheme.typography.labelLargeEmphasized, maxLines = 1, softWrap = false)
        }

        FilledTonalButton(
          onClick = onDeny,
          shape = RoundedCornerShape(10.dp),
          colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = sem.dangerContainer,
            contentColor = sem.danger,
          ),
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 11.dp),
          modifier = Modifier
            .weight(0.95f)
            .semantics { contentDescription = "Deny decision" },
        ) {
          Text("Deny", style = MaterialTheme.typography.labelLargeEmphasized, maxLines = 1, softWrap = false)
        }

        FilledTonalButton(
          onClick = onInspect,
          shape = ButtonGroupDefaults.connectedTrailingButtonShape,
          colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = cs.surfaceContainerHighest,
            contentColor = cs.onSurface,
          ),
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 11.dp),
          modifier = Modifier
            .weight(0.95f)
            .semantics { contentDescription = "Inspect decision" },
        ) {
          Text("Inspect", style = MaterialTheme.typography.labelLargeEmphasized, maxLines = 1, softWrap = false)
        }
      }
    }
  }
}

@Composable
private fun MissionCard(group: MissionGroup, onClick: () -> Unit) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val (statusBg, statusFg) = when {
    group.hasPendingApproval -> sem.amberContainer to sem.amber
    group.isDone -> sem.emeraldContainer to sem.emerald
    else -> cs.primaryContainer to cs.onPrimaryContainer
  }
  val pillLabel = when {
    group.hasPendingApproval -> "1 blocked"
    group.isDone -> "Done"
    group.workers.size == 1 -> "1 worker"
    group.workers.isNotEmpty() -> "${group.workers.size} workers"
    else -> group.root.status.replace('_', ' ')
  }

  Surface(
    onClick = onClick,
    shape = RoundedCornerShape(26.dp),
    color = cs.surfaceContainer,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(modifier = Modifier.padding(16.dp)) {
      // Card header
      Row(verticalAlignment = Alignment.CenterVertically) {
        if (!group.isDone && !group.hasPendingApproval) {
          LoadingIndicator(
            modifier = Modifier.size(22.dp),
            color = cs.primary,
          )
        } else {
          Box(
            modifier = Modifier
              .size(28.dp)
              .clip(CircleShape)
              .background(statusBg),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              KeelIcons.Branch,
              contentDescription = null,
              tint = statusFg,
              modifier = Modifier.size(15.dp),
            )
          }
        }
        Spacer(Modifier.width(10.dp))
        Text(
          text = group.root.title,
          style = MaterialTheme.typography.titleMediumEmphasized,
          color = cs.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(8.dp))
        Surface(shape = CircleShape, color = statusBg) {
          Text(
            text = pillLabel,
            style = MaterialTheme.typography.labelSmallEmphasized,
            color = statusFg,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
          )
        }
      }

      // Nested worker rows (tonal inset, zero hairline border soup)
      if (group.workers.isNotEmpty()) {
        Spacer(Modifier.height(12.dp))
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          for (w in group.workers) {
            val wColor = when (w.status) {
              "done" -> sem.emerald
              "waiting_approval", "waiting_signal" -> sem.amber
              "failed", "cancelled" -> sem.danger
              else -> cs.primary
            }
            Surface(
              shape = RoundedCornerShape(16.dp),
              color = cs.surfaceContainerLow,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                if (w.status == "running") {
                  LoadingIndicator(
                    modifier = Modifier.size(18.dp),
                    color = cs.primary,
                  )
                } else {
                  Box(
                    modifier = Modifier
                      .size(7.dp)
                      .clip(CircleShape)
                      .background(wColor),
                  )
                }
                Spacer(Modifier.width(10.dp))
                Surface(
                  shape = RoundedCornerShape(8.dp),
                  color = if (w.adapterKind == "pi") sem.emeraldContainer else cs.primaryContainer,
                ) {
                  Text(
                    text = w.adapterKind ?: "agent",
                    style = MaterialTheme.typography.labelSmallEmphasized,
                    color = if (w.adapterKind == "pi") sem.emerald else cs.onPrimaryContainer,
                    fontFamily = FontFamily.Monospace,
                    modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                  )
                }
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                  Text(
                    text = w.title,
                    style = MaterialTheme.typography.bodyMedium,
                    color = cs.onSurface,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Text(
                    text = w.lod0Summary.ifBlank { w.status.replace('_', ' ') },
                    style = MaterialTheme.typography.labelMedium,
                    color = cs.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
            }
          }
        }
      }

      // Latest Board digest strip
      if (group.latestBoard != null) {
        Spacer(Modifier.height(10.dp))
        Surface(
          shape = RoundedCornerShape(14.dp),
          color = cs.surfaceContainerHighest,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = "${group.latestBoard.authorId}: ${group.latestBoard.text}",
              style = MaterialTheme.typography.labelMedium,
              color = cs.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(6.dp))
            Icon(
              KeelIcons.ChevronRight,
              contentDescription = null,
              tint = cs.onSurfaceVariant,
              modifier = Modifier.size(16.dp),
            )
          }
        }
      }
    }
  }
}
