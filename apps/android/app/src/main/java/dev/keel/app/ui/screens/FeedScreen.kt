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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.keel.app.protocol.FeedEventDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val FILTERS = listOf("all" to "All", "webhook" to "Webhooks", "collab" to "Collab", "approval" to "Approvals")

@Composable
fun FeedScreen(
  events: List<FeedEventDto>,
  onOpenTask: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  var filter by remember { mutableStateOf("all") }
  val shown = if (filter == "all") events else events.filter { it.category == filter }
  val navBottom = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()

  val chipShapes = ToggleButtonDefaults.shapes(
    shape = RoundedCornerShape(14.dp),
    checkedShape = CircleShape,
  )
  val chipColors = ToggleButtonDefaults.tonalToggleButtonColors(
    containerColor = cs.surfaceContainerHigh,
    contentColor = cs.onSurfaceVariant,
    checkedContainerColor = cs.primary,
    checkedContentColor = cs.onPrimary,
  )

  Column(modifier = modifier.fillMaxSize().background(cs.background)) {
    // Shape-morphing M3 Expressive filter chips
    LazyRow(
      contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      items(FILTERS, key = { it.first }) { (key, label) ->
        TonalToggleButton(
          checked = filter == key,
          onCheckedChange = { if (it) filter = key },
          shapes = chipShapes,
          colors = chipColors,
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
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

    LazyColumn(
      modifier = Modifier.weight(1f).fillMaxWidth(),
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 128.dp + navBottom),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (shown.isEmpty()) {
        item {
          Column(
            modifier = Modifier.fillMaxWidth().padding(top = 64.dp, start = 20.dp, end = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Box(
              modifier = Modifier
                .size(64.dp)
                .clip(MaterialShapes.SoftBurst.toShape())
                .background(cs.surfaceContainerHigh),
              contentAlignment = Alignment.Center,
            ) {
              Icon(KeelIcons.Feed, contentDescription = null, tint = cs.primary, modifier = Modifier.size(26.dp))
            }
            Spacer(Modifier.height(14.dp))
            Text("No events yet", style = MaterialTheme.typography.titleMediumEmphasized, color = cs.onBackground)
            Spacer(Modifier.height(4.dp))
            Text(
              "Webhooks, board mentions, and task events appear here live.",
              style = MaterialTheme.typography.bodyMedium,
              color = cs.onSurfaceVariant,
            )
          }
        }
      } else {
        items(shown, key = { it.id }) { ev ->
          FeedRow(event = ev, onClick = { ev.taskId?.let(onOpenTask) })
        }
      }
    }
  }
}

@Composable
private fun FeedRow(event: FeedEventDto, onClick: () -> Unit) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val (icon, tint, soft) = when (event.category) {
    "webhook" -> Triple(KeelIcons.Feed, cs.primary, cs.primaryContainer)
    "approval" -> Triple(KeelIcons.Shield, sem.amber, sem.amberContainer)
    "collab" -> Triple(KeelIcons.Talk, sem.emerald, sem.emeraldContainer)
    else -> Triple(KeelIcons.Branch, cs.onSurfaceVariant, cs.surfaceContainerHighest)
  }
  val badgeShape = when (event.category) {
    "webhook" -> MaterialShapes.SoftBurst.toShape()
    "approval" -> MaterialShapes.Cookie7Sided.toShape()
    "collab" -> MaterialShapes.Clover4Leaf.toShape()
    else -> RoundedCornerShape(14.dp)
  }
  val fmt = remember { SimpleDateFormat("HH:mm", Locale.getDefault()) }

  Surface(
    onClick = onClick,
    enabled = event.taskId != null,
    shape = RoundedCornerShape(22.dp),
    color = cs.surfaceContainer,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier = Modifier.padding(14.dp),
      verticalAlignment = Alignment.Top,
    ) {
      Box(
        modifier = Modifier
          .size(40.dp)
          .clip(badgeShape)
          .background(soft),
        contentAlignment = Alignment.Center,
      ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(18.dp))
      }
      Spacer(Modifier.width(12.dp))
      Column(modifier = Modifier.weight(1f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(
            text = event.source,
            style = MaterialTheme.typography.labelSmallEmphasized,
            color = tint,
            fontFamily = FontFamily.Monospace,
          )
          Spacer(Modifier.weight(1f))
          Text(
            text = fmt.format(Date(event.ts)),
            style = MaterialTheme.typography.labelSmall,
            color = cs.onSurfaceVariant,
            fontFamily = FontFamily.Monospace,
          )
        }
        Spacer(Modifier.height(3.dp))
        Text(
          text = event.title,
          style = MaterialTheme.typography.titleSmallEmphasized,
          color = cs.onSurface,
        )
        if (event.detail.isNotBlank()) {
          Spacer(Modifier.height(3.dp))
          Text(
            text = event.detail,
            style = MaterialTheme.typography.bodyMedium,
            color = cs.onSurfaceVariant,
          )
        }
      }
    }
  }
}
