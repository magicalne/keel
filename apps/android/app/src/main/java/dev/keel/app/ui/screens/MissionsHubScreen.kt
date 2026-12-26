package dev.keel.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.keel.app.data.KeelUiState
import dev.keel.app.data.LinkStatus
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

/**
 * Secondary hub housing Missions (approvals, active & completed missions)
 * and Activity (live webhooks, collab mentions, approvals).
 */
@Composable
fun MissionsHubScreen(
  state: KeelUiState,
  onBack: () -> Unit,
  onOpenSettings: () -> Unit,
  onApprove: (String) -> Unit,
  onDeny: (String) -> Unit,
  onInspectMission: (rootTaskId: String, focusTaskId: String?) -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  var segment by remember { mutableStateOf("missions") }

  val dotColor = when (state.linkStatus) {
    LinkStatus.CONNECTED -> sem.emerald
    LinkStatus.CONNECTING -> sem.amber
    LinkStatus.ERROR, LinkStatus.DISCONNECTED -> sem.danger
  }
  val pillLabel = when (state.linkStatus) {
    LinkStatus.CONNECTED -> state.machine
    LinkStatus.CONNECTING -> "reconnecting…"
    LinkStatus.ERROR, LinkStatus.DISCONNECTED -> "offline"
  }

  Column(modifier = Modifier.fillMaxSize().background(cs.background)) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(60.dp)
        .padding(horizontal = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      FilledTonalIconButton(
        onClick = onBack,
        colors = IconButtonDefaults.filledTonalIconButtonColors(
          containerColor = cs.surfaceContainerHigh,
          contentColor = cs.onSurface,
        ),
        modifier = Modifier
          .size(40.dp)
          .semantics { contentDescription = "Back" },
      ) {
        Icon(KeelIcons.Back, contentDescription = null, modifier = Modifier.size(18.dp))
      }
      Spacer(Modifier.width(12.dp))
      Text(
        text = "Missions & Activity",
        style = MaterialTheme.typography.titleLargeEmphasized,
        color = cs.onBackground,
        modifier = Modifier.weight(1f),
      )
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
            text = pillLabel,
            style = MaterialTheme.typography.labelSmall,
            color = if (state.linkStatus == LinkStatus.CONNECTED) cs.onSurfaceVariant else dotColor,
            fontFamily = FontFamily.Monospace,
          )
        }
      }
    }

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
      TonalToggleButton(
        checked = segment == "missions",
        onCheckedChange = { if (it) segment = "missions" },
        shapes = ButtonGroupDefaults.connectedLeadingButtonShapes(),
        colors = segColors,
        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
        modifier = Modifier
          .weight(1f)
          .semantics { contentDescription = "Missions segment" },
      ) {
        Text("Missions", style = MaterialTheme.typography.labelLargeEmphasized, maxLines = 1)
      }
      TonalToggleButton(
        checked = segment == "activity",
        onCheckedChange = { if (it) segment = "activity" },
        shapes = ButtonGroupDefaults.connectedTrailingButtonShapes(),
        colors = segColors,
        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
        modifier = Modifier
          .weight(1f)
          .semantics { contentDescription = "Activity segment" },
      ) {
        Text("Activity", style = MaterialTheme.typography.labelLargeEmphasized, maxLines = 1)
      }
    }

    when (segment) {
      "missions" -> NowScreen(
        state = state,
        onApprove = onApprove,
        onDeny = onDeny,
        onInspectMission = onInspectMission,
        modifier = Modifier.weight(1f).fillMaxWidth(),
      )
      else -> FeedScreen(
        events = state.feedEvents,
        onOpenTask = { tid ->
          val rootId = state.tasks[tid]?.rootTaskId ?: tid
          onInspectMission(rootId, tid)
        },
        modifier = Modifier.weight(1f).fillMaxWidth(),
      )
    }
  }
}
