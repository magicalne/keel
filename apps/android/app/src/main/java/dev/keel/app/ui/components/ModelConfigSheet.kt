package dev.keel.app.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ToggleButtonDefaults
import androidx.compose.material3.TonalToggleButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.protocol.AgentRuntimeInfoDto
import dev.keel.app.protocol.ModelInfoDto
import dev.keel.app.ui.theme.KeelIcons

@Composable
fun ModelConfigSheet(
  activeProvider: String?,
  activeAgentKind: String,
  activeModelId: String,
  activeEffort: String,
  activeMode: String,
  defaultAgent: String,
  models: List<ModelInfoDto>,
  agents: List<AgentRuntimeInfoDto>,
  onSelectModel: (provider: String, modelId: String) -> Unit,
  onSelectEffort: (String) -> Unit,
  onSelectMode: (String) -> Unit,
  onSelectDefaultAgent: (String) -> Unit,
  onNewSession: () -> Unit,
  onCompactSession: () -> Unit,
  onDismiss: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  var query by remember { mutableStateOf("") }
  val scopedModels = remember(models, activeAgentKind) {
    val match = if (activeAgentKind == "agy") {
      models.filter { it.agentKind == "agy" }
    } else {
      models.filter { it.agentKind == "pi-durable" || it.agentKind == "pi" }
    }
    if (match.isNotEmpty()) match else models
  }
  val filtered = remember(scopedModels, query) {
    val q = query.trim().lowercase()
    if (q.isEmpty()) scopedModels.take(24)
    else scopedModels.filter {
      "${it.provider}/${it.id}".lowercase().contains(q) || it.label.lowercase().contains(q)
    }.take(24)
  }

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
          text = "Model & Agent Controls",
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
      Text("THINKING EFFORT", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      val efforts = listOf("off" to "Off", "low" to "Low", "medium" to "Med", "high" to "High")
      val toggleColors = ToggleButtonDefaults.tonalToggleButtonColors(
        containerColor = cs.surfaceContainerHigh,
        contentColor = cs.onSurfaceVariant,
        checkedContainerColor = cs.primary,
        checkedContentColor = cs.onPrimary,
      )
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        efforts.forEachIndexed { idx, (id, label) ->
          val shapes = when (idx) {
            0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
            efforts.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
            else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
          }
          TonalToggleButton(
            checked = activeEffort == id,
            onCheckedChange = { if (it) onSelectEffort(id) },
            shapes = shapes,
            colors = toggleColors,
            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
            modifier = Modifier.weight(1f),
          ) {
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
          }
        }
      }

      Spacer(Modifier.height(16.dp))
      Text("EXECUTION MODE", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      val modes = listOf("plan" to "Plan", "accept-edits" to "Edits", "auto" to "Auto")
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        modes.forEachIndexed { idx, (id, label) ->
          val shapes = when (idx) {
            0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
            modes.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
            else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
          }
          TonalToggleButton(
            checked = activeMode == id,
            onCheckedChange = { if (it) onSelectMode(id) },
            shapes = shapes,
            colors = toggleColors,
            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
            modifier = Modifier.weight(1f),
          ) {
            Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1)
          }
        }
      }

      Spacer(Modifier.height(16.dp))
      Text("DEFAULT AGENT", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      val agentList = if (agents.isNotEmpty()) agents.map { it.kind } else listOf("agy", "pi")
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
      ) {
        agentList.forEachIndexed { idx, kind ->
          val shapes = when {
            agentList.size == 1 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
            idx == 0 -> ButtonGroupDefaults.connectedLeadingButtonShapes()
            idx == agentList.lastIndex -> ButtonGroupDefaults.connectedTrailingButtonShapes()
            else -> ButtonGroupDefaults.connectedMiddleButtonShapes()
          }
          TonalToggleButton(
            checked = defaultAgent == kind,
            onCheckedChange = { if (it) onSelectDefaultAgent(kind) },
            shapes = shapes,
            colors = toggleColors,
            modifier = Modifier.weight(1f),
          ) {
            Text(kind, style = MaterialTheme.typography.labelLarge)
          }
        }
      }

      Spacer(Modifier.height(16.dp))
      Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
        FilledTonalButton(
          onClick = {
            onCompactSession()
            onDismiss()
          },
          shape = CircleShape,
          modifier = Modifier.weight(1f),
        ) {
          Text("Compact", style = MaterialTheme.typography.labelLarge)
        }
        FilledTonalButton(
          onClick = {
            onNewSession()
            onDismiss()
          },
          shape = CircleShape,
          modifier = Modifier.weight(1f),
        ) {
          Text("New Session", style = MaterialTheme.typography.labelLarge)
        }
      }

      Spacer(Modifier.height(20.dp))
      Text("MODEL", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      Spacer(Modifier.height(8.dp))
      OutlinedTextField(
        value = query,
        onValueChange = { query = it },
        placeholder = { Text("Filter models…", style = MaterialTheme.typography.labelMedium) },
        singleLine = true,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier.fillMaxWidth(),
      )
      Spacer(Modifier.height(8.dp))
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        for (m in filtered) {
          val active = m.id == activeModelId && (activeProvider == null || m.provider == activeProvider)
          Surface(
            onClick = {
              onSelectModel(m.provider, m.id)
              onDismiss()
            },
            shape = RoundedCornerShape(16.dp),
            color = if (active) cs.primaryContainer else cs.surfaceContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
              Text(
                text = "${m.provider}/${m.id}",
                style = MaterialTheme.typography.titleSmallEmphasized,
                color = if (active) cs.onPrimaryContainer else cs.onSurface,
                fontFamily = FontFamily.Monospace,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                text = "${m.agentKind} · ${m.label}",
                style = MaterialTheme.typography.labelSmall,
                color = if (active) cs.onPrimaryContainer.copy(alpha = 0.8f) else cs.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
      }
    }
  }
}
