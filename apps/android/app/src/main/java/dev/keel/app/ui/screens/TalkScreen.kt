package dev.keel.app.ui.screens

import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.KeelUiState
import dev.keel.app.protocol.ChatEntryDto
import dev.keel.app.ui.theme.KeelIcons

@Composable
fun TalkScreen(
  state: KeelUiState,
  onOpenMission: (String) -> Unit,
  onOpenSessions: () -> Unit = {},
  onOpenModelConfig: () -> Unit = {},
  onOpenReview: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val listState = rememberLazyListState()
  val roots = state.tasks.values.filter { it.parentTaskId == null || !state.tasks.containsKey(it.parentTaskId) }
  val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
  val activeSess = state.activeSession

  LaunchedEffect(state.chat.size, state.streamingDeltas.size) {
    val total = state.chat.size + state.streamingDeltas.size
    if (total > 0) listState.animateScrollToItem((total - 1).coerceAtLeast(0))
  }

  Column(modifier = modifier.fillMaxSize().background(cs.background)) {
    // Uniform Session & Model Pill Bar (identical controls across Meta, agy, pi, worktree sessions)
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 16.dp, vertical = 6.dp),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Surface(
        onClick = onOpenSessions,
        shape = CircleShape,
        color = cs.surfaceContainerHigh,
      ) {
        Text(
          text = activeSess?.title ?: "Meta",
          style = MaterialTheme.typography.labelMediumEmphasized,
          color = cs.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
        )
      }
      Surface(
        onClick = onOpenModelConfig,
        shape = CircleShape,
        color = cs.secondaryContainer,
        modifier = Modifier.weight(1f, fill = false),
      ) {
        val modelLabel = if (activeSess?.provider != null) {
          "${activeSess.provider}/${activeSess.modelId}"
        } else {
          activeSess?.modelId ?: state.defaultModel
        }
        val label = "${activeSess?.agentKind ?: state.defaultAgent} · $modelLabel"
        Text(
          text = label,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSecondaryContainer,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
        )
      }
      Surface(
        onClick = onOpenReview,
        shape = CircleShape,
        color = cs.surfaceContainerHigh,
      ) {
        Text(
          text = "Diff",
          style = MaterialTheme.typography.labelMedium,
          color = cs.primary,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
        )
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
          modifier = Modifier.fillMaxWidth().padding(top = 80.dp, start = 20.dp, end = 20.dp),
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
          Text("Clean command thread", style = MaterialTheme.typography.titleLargeEmphasized, color = cs.onBackground)
          Spacer(Modifier.height(6.dp))
          Text(
            "Tasks and approvals live in Now. This lane stays conversational.",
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
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
          MetaReply(text = entry.text, streaming = false)
          val cited = if (!entry.taskIds.isNullOrEmpty()) {
            entry.taskIds.mapNotNull { state.tasks[it] }
          } else if (entry.id == state.chat.lastOrNull { it.role == "assistant" }?.id) {
            roots
          } else {
            emptyList()
          }
          for (mission in cited) {
            val workerCount = state.tasks.values.count { it.rootTaskId == mission.id && it.id != mission.id }
            MissionCitationChip(
              title = mission.title,
              subtitle = when (workerCount) {
                0 -> mission.status.replace('_', ' ')
                1 -> "1 worker"
                else -> "$workerCount workers"
              },
              onClick = { onOpenMission(mission.rootTaskId) },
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
private fun MissionCitationChip(title: String, subtitle: String, onClick: () -> Unit) {
  val cs = MaterialTheme.colorScheme
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = cs.secondaryContainer,
    modifier = Modifier.padding(start = 15.dp),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        KeelIcons.ArrowUpRight,
        contentDescription = null,
        tint = cs.onSecondaryContainer,
        modifier = Modifier.size(15.dp),
      )
      Spacer(Modifier.width(7.dp))
      Text(
        text = title,
        style = MaterialTheme.typography.labelMediumEmphasized,
        color = cs.onSecondaryContainer,
      )
      Spacer(Modifier.width(6.dp))
      Text(
        text = "· $subtitle",
        style = MaterialTheme.typography.labelMedium,
        color = cs.onSecondaryContainer.copy(alpha = 0.8f),
      )
    }
  }
}
