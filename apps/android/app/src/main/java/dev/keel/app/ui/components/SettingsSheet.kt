package dev.keel.app.ui.components

import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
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
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.keel.app.data.PathCompletionDto
import dev.keel.app.data.SavedConnection
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import kotlinx.coroutines.delay

@Composable
fun SettingsSheet(
  selectedThemeId: String,
  voiceReady: Boolean,
  workspaceDir: String?,
  repos: List<RepoRecordDto>,
  connections: List<SavedConnection>,
  activeId: String?,
  onSelectTheme: (String) -> Unit,
  onOpenRepo: (String) -> Unit,
  onImportRepo: (String) -> Unit,
  onRemoveRepo: (String) -> Unit,
  onCompletePath: suspend (String) -> List<PathCompletionDto> = { emptyList() },
  onSelectConnection: (SavedConnection) -> Unit,
  onUnpairConnection: (SavedConnection) -> Unit,
  onAddConnection: () -> Unit,
  onDismiss: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  var repoInput by remember { mutableStateOf("") }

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

      val context = LocalContext.current
      val lifecycleOwner = LocalLifecycleOwner.current
      val checkBatteryExempt: () -> Boolean = {
        runCatching {
          context.getSystemService(PowerManager::class.java)
            ?.isIgnoringBatteryOptimizations(context.packageName) == true
        }.getOrDefault(false)
      }
      var batteryExempt by remember { mutableStateOf(checkBatteryExempt()) }
      DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
          if (event == Lifecycle.Event.ON_RESUME) {
            batteryExempt = checkBatteryExempt()
          }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
      }
      Spacer(Modifier.height(8.dp))
      Surface(
        onClick = {
          if (!batteryExempt) {
            runCatching {
              context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }.onFailure {
              runCatching {
                context.startActivity(
                  Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", context.packageName, null),
                  ),
                )
              }
            }
          }
        },
        shape = RoundedCornerShape(20.dp),
        color = cs.surfaceContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Column(modifier = Modifier.weight(1f)) {
            Text(
              "Background Voice (Battery)",
              style = MaterialTheme.typography.titleSmallEmphasized,
              color = cs.onSurface,
            )
            Text(
              if (batteryExempt) "Screen-off voice allowed" else "Optimized — tap to allow screen-off voice",
              style = MaterialTheme.typography.labelMedium,
              color = cs.onSurfaceVariant,
            )
          }
          Surface(
            shape = CircleShape,
            color = if (batteryExempt) sem.emeraldContainer else sem.amberContainer,
          ) {
            Text(
              text = if (batteryExempt) "Unrestricted" else "Optimize",
              style = MaterialTheme.typography.labelSmallEmphasized,
              color = if (batteryExempt) sem.emerald else sem.amber,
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

      Spacer(Modifier.height(12.dp))
      FilledTonalButton(
        onClick = onAddConnection,
        shape = CircleShape,
        modifier = Modifier
          .fillMaxWidth()
          .height(48.dp),
      ) {
        Text("+ Pair another PC", style = MaterialTheme.typography.titleSmallEmphasized)
      }

      Spacer(Modifier.height(22.dp))
      var showAllRepos by remember { mutableStateOf(false) }
      val visibleRepos = remember(repos, showAllRepos) {
        if (showAllRepos || repos.size <= 3) repos
        else repos.sortedByDescending { it.active }.take(2)
      }
      Text("WORKSPACE & REPOS (${repos.size})", style = MaterialTheme.typography.labelSmallEmphasized, color = cs.onSurfaceVariant)
      if (!workspaceDir.isNullOrBlank()) {
        Spacer(Modifier.height(4.dp))
        Text(
          text = workspaceDir,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSurfaceVariant,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Spacer(Modifier.height(10.dp))
      if (repos.isEmpty()) {
        Surface(
          shape = RoundedCornerShape(16.dp),
          color = cs.surfaceContainer,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(
            text = "No git repos imported yet. Import a path on your PC below.",
            style = MaterialTheme.typography.labelMedium,
            color = cs.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
          )
        }
      } else {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          for (repo in visibleRepos) {
            Surface(
              onClick = { onOpenRepo(repo.id) },
              shape = RoundedCornerShape(18.dp),
              color = if (repo.active) cs.surfaceContainerHigh else cs.surfaceContainer,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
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
                  Icon(
                    KeelIcons.Close,
                    contentDescription = "Remove repo",
                    tint = cs.onSurfaceVariant,
                    modifier = Modifier.size(14.dp),
                  )
                }
              }
            }
          }
          if (repos.size > 3) {
            FilledTonalButton(
              onClick = { showAllRepos = !showAllRepos },
              shape = CircleShape,
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(
                text = if (showAllRepos) "Collapse repos" else "Show all ${repos.size} repos",
                style = MaterialTheme.typography.labelMedium,
              )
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
          shape = RoundedCornerShape(16.dp),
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
