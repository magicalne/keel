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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import dev.keel.app.data.SavedConnection
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

@Composable
fun SettingsSheet(
  selectedThemeId: String,
  voiceReady: Boolean,
  connections: List<SavedConnection>,
  activeId: String?,
  onSelectTheme: (String) -> Unit,
  onSelectConnection: (SavedConnection) -> Unit,
  onUnpairConnection: (SavedConnection) -> Unit,
  onAddConnection: () -> Unit,
  onDismiss: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = cs.surfaceContainerLow,
    shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .padding(horizontal = 20.dp)
        .padding(bottom = 24.dp),
    ) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
          text = "Connection & Settings",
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
          modifier = Modifier
            .size(36.dp)
            .semantics { contentDescription = "Close settings" },
        ) {
          Icon(KeelIcons.Close, contentDescription = null, modifier = Modifier.size(16.dp))
        }
      }

      Spacer(Modifier.height(20.dp))
      Text("APPEARANCE", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(10.dp))

      val toggleColors = ToggleButtonDefaults.tonalToggleButtonColors(
        containerColor = cs.surfaceContainerHigh,
        contentColor = cs.onSurfaceVariant,
        checkedContainerColor = cs.primary,
        checkedContentColor = cs.onPrimary,
      )
      val modes = listOf(
        Triple("obsidian", "Obsidian", "Obsidian Dark"),
        Triple("porcelain", "Porcelain", "Porcelain Light"),
        Triple("dynamic", "Dynamic", "Dynamic Color"),
      )

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        modes.forEachIndexed { idx, (id, label, desc) ->
          val shapes = when (idx) {
            0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
            modes.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
            else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
          }
          TonalToggleButton(
            checked = selectedThemeId == id,
            onCheckedChange = { if (it) onSelectTheme(id) },
            shapes = shapes,
            colors = toggleColors,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
            modifier = Modifier
              .weight(1f)
              .semantics { contentDescription = desc },
          ) {
            Text(
              text = label,
              style = MaterialTheme.typography.labelLarge,
              maxLines = 1,
              softWrap = false,
            )
          }
        }
      }

      if (selectedThemeId == "dynamic") {
        Spacer(Modifier.height(8.dp))
        Text(
          text = "Material You wallpaper colors · fixed approval & diff semantics",
          style = MaterialTheme.typography.labelMedium,
          color = cs.onSurfaceVariant,
        )
      }

      Spacer(Modifier.height(22.dp))
      Text("LOCAL VOICE ENGINE", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(10.dp))
      Surface(
        shape = RoundedCornerShape(20.dp),
        color = cs.surfaceContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(38.dp)
              .clip(CircleShape)
              .background(if (voiceReady) sem.emeraldContainer else cs.surfaceContainerHighest),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              KeelIcons.Mic,
              contentDescription = null,
              tint = if (voiceReady) sem.emerald else cs.onSurfaceVariant,
              modifier = Modifier.size(18.dp),
            )
          }
          Spacer(Modifier.width(12.dp))
          Column(modifier = Modifier.weight(1f)) {
            Text("Parakeet + Silero VAD", style = MaterialTheme.typography.titleSmallEmphasized, color = cs.onSurface)
            Text("Runs locally on your PC daemon", style = MaterialTheme.typography.labelMedium, color = cs.onSurfaceVariant)
          }
          Surface(
            shape = CircleShape,
            color = if (voiceReady) sem.emeraldContainer else cs.surfaceContainerHighest,
          ) {
            Text(
              text = if (voiceReady) "Ready" else "Standby",
              style = MaterialTheme.typography.labelSmallEmphasized,
              color = if (voiceReady) sem.emerald else cs.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
          }
        }
      }

      Spacer(Modifier.height(22.dp))
      Text("PAIRED PCS (LAN)", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(10.dp))
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (conn in connections) {
          val active = conn.id == activeId
          Surface(
            onClick = { onSelectConnection(conn) },
            shape = RoundedCornerShape(20.dp),
            color = if (active) cs.surfaceContainerHigh else cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 16.dp, vertical = 13.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Box(
                modifier = Modifier
                  .size(9.dp)
                  .clip(CircleShape)
                  .background(if (active) sem.emerald else cs.outline),
              )
              Spacer(Modifier.width(12.dp))
              Column(modifier = Modifier.weight(1f)) {
                Text(conn.name, style = MaterialTheme.typography.titleSmallEmphasized, color = cs.onSurface)
                Text(
                  text = conn.httpUrl,
                  style = MaterialTheme.typography.labelMedium,
                  color = cs.onSurfaceVariant,
                  fontFamily = FontFamily.Monospace,
                )
              }
              Box(
                modifier = Modifier
                  .size(32.dp)
                  .clip(CircleShape)
                  .clickable { onUnpairConnection(conn) },
                contentAlignment = Alignment.Center,
              ) {
                Icon(KeelIcons.Close, contentDescription = "Unpair", tint = cs.onSurfaceVariant, modifier = Modifier.size(15.dp))
              }
            }
          }
        }
      }

      Spacer(Modifier.height(16.dp))
      FilledTonalButton(
        onClick = onAddConnection,
        shape = CircleShape,
        modifier = Modifier
          .fillMaxWidth()
          .height(50.dp),
      ) {
        Text("+ Pair another PC", style = MaterialTheme.typography.titleSmallEmphasized)
      }
    }
  }
}
