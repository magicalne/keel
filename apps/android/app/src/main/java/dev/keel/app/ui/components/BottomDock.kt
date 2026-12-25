package dev.keel.app.ui.components

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.FloatingToolbarDefaults
import androidx.compose.material3.FloatingToolbarHorizontalFabPosition
import androidx.compose.material3.HorizontalFloatingToolbar
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

enum class KeelTab(val label: String) {
  NOW("Now"),
  TALK("Talk"),
  FEED("Feed"),
}

@Composable
fun KeelFloatingDock(
  activeTab: KeelTab,
  pendingDecisions: Int,
  textMode: Boolean,
  draft: String,
  repos: List<RepoRecordDto> = emptyList(),
  onSelectTab: (KeelTab) -> Unit,
  onToggleTextMode: (Boolean) -> Unit,
  onDraftChange: (String) -> Unit,
  onSendText: () -> Unit,
  onStartVoice: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val focusManager = LocalFocusManager.current
  val spatial = MaterialTheme.motionScheme.fastSpatialSpec<Float>()
  val effects = MaterialTheme.motionScheme.fastEffectsSpec<Float>()

  AnimatedContent(
    targetState = textMode,
    transitionSpec = {
      (fadeIn(effects) + scaleIn(initialScale = 0.92f, animationSpec = spatial)) togetherWith
        (fadeOut(effects) + scaleOut(targetScale = 0.94f, animationSpec = spatial))
    },
    modifier = modifier,
    label = "dockMode",
  ) { isTyping ->
    if (isTyping) {
      Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (draft.startsWith("/")) {
          val quick = listOf("/switch", "/model", "/repo", "/review", "/new", "/compact")
            .filter { it.startsWith(draft.trim().lowercase()) || draft.trim() == "/" }
          if (quick.isNotEmpty()) {
            Row(
              modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              for (cmd in quick) {
                Surface(
                  onClick = { onDraftChange("$cmd ") },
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
          val atMatch = Regex("(?:^|\\s)(@([^\\s]*))$").find(draft)
          if (atMatch != null) {
            val token = atMatch.groupValues[1]
            val query = atMatch.groupValues[2].lowercase()
            val sortedRepos = repos.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
            val chips = buildList {
              for (r in sortedRepos) {
                val matches = query.isEmpty() ||
                  r.name.lowercase().contains(query) ||
                  (r.aliases?.any { it.lowercase().contains(query) } == true)
                if (matches) add("@${r.name}")
              }
              if (query.isEmpty() || "meta".contains(query)) {
                add("@meta")
              }
            }
            if (chips.isNotEmpty()) {
              Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                for (chip in chips) {
                  Surface(
                    onClick = {
                      val replaceAt = draft.length - token.length
                      onDraftChange(draft.substring(0, replaceAt) + "$chip ")
                    },
                    shape = CircleShape,
                    color = cs.primaryContainer,
                  ) {
                    Text(
                      text = chip,
                      style = MaterialTheme.typography.labelMedium,
                      color = cs.onPrimaryContainer,
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                  }
                }
              }
            }
          }
        }
        Surface(
          shape = CircleShape,
          color = cs.surfaceContainerHigh,
          shadowElevation = 10.dp,
          modifier = Modifier.fillMaxWidth(),
        ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 6.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          FilledTonalIconButton(
            onClick = {
              focusManager.clearFocus()
              onToggleTextMode(false)
            },
            colors = IconButtonDefaults.filledTonalIconButtonColors(
              containerColor = cs.surfaceContainerHighest,
              contentColor = cs.primary,
            ),
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Switch to voice" },
          ) {
            Icon(KeelIcons.Mic, contentDescription = null, modifier = Modifier.size(20.dp))
          }

          Box(
            modifier = Modifier
              .weight(1f)
              .padding(horizontal = 12.dp, vertical = 8.dp),
            contentAlignment = Alignment.CenterStart,
          ) {
            if (draft.isEmpty()) {
              Text(
                text = "Command Keel…",
                style = MaterialTheme.typography.bodyLarge,
                color = cs.onSurfaceVariant,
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
                  if (draft.isNotBlank()) {
                    focusManager.clearFocus()
                    onSendText()
                  }
                },
              ),
              maxLines = 3,
              modifier = Modifier
                .fillMaxWidth()
                .semantics { contentDescription = "Command input" },
            )
          }

          val enabled = draft.isNotBlank()
          Surface(
            onClick = {
              if (enabled) {
                focusManager.clearFocus()
                onSendText()
              }
            },
            enabled = enabled,
            shape = CircleShape,
            color = if (enabled) cs.primary else cs.surfaceContainerHighest,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Send command" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(
                KeelIcons.Send,
                contentDescription = null,
                tint = if (enabled) cs.onPrimary else cs.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
              )
            }
          }
        }
      }
      }
    } else {
      HorizontalFloatingToolbar(
        expanded = true,
        colors = FloatingToolbarDefaults.standardFloatingToolbarColors(
          toolbarContainerColor = cs.surfaceContainerHigh,
          toolbarContentColor = cs.onSurfaceVariant,
          fabContainerColor = cs.primary,
          fabContentColor = cs.onPrimary,
        ),
        contentPadding = PaddingValues(horizontal = 8.dp),
        floatingActionButtonPosition = FloatingToolbarHorizontalFabPosition.End,
        expandedShadowElevation = 10.dp,
        collapsedShadowElevation = 6.dp,
        floatingActionButton = {
          FloatingToolbarDefaults.VibrantFloatingActionButton(
            onClick = onStartVoice,
            containerColor = cs.primary,
            contentColor = cs.onPrimary,
            shape = RoundedCornerShape(20.dp),
            modifier = Modifier.semantics { contentDescription = "Tap to speak" },
          ) {
            Icon(KeelIcons.Mic, contentDescription = null, modifier = Modifier.size(24.dp))
          }
        },
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          ToolbarTabItem(
            label = KeelTab.NOW.label,
            icon = KeelIcons.Now,
            selected = activeTab == KeelTab.NOW,
            badgeCount = pendingDecisions,
            onClick = { onSelectTab(KeelTab.NOW) },
          )
          ToolbarTabItem(
            label = KeelTab.TALK.label,
            icon = KeelIcons.Talk,
            selected = activeTab == KeelTab.TALK,
            badgeCount = 0,
            onClick = { onSelectTab(KeelTab.TALK) },
          )
          ToolbarTabItem(
            label = KeelTab.FEED.label,
            icon = KeelIcons.Feed,
            selected = activeTab == KeelTab.FEED,
            badgeCount = 0,
            onClick = { onSelectTab(KeelTab.FEED) },
          )
          Spacer(Modifier.width(4.dp))
          Box(
            modifier = Modifier
              .width(1.dp)
              .height(22.dp)
              .background(cs.outlineVariant),
          )
          Spacer(Modifier.width(2.dp))
          IconButton(
            onClick = { onToggleTextMode(true) },
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Type command" },
          ) {
            Icon(
              KeelIcons.Keyboard,
              contentDescription = null,
              tint = cs.onSurfaceVariant,
              modifier = Modifier.size(20.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun ToolbarTabItem(
  label: String,
  icon: ImageVector,
  selected: Boolean,
  badgeCount: Int,
  onClick: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val fg = if (selected) cs.onSecondaryContainer else cs.onSurfaceVariant

  Box(
    modifier = Modifier
      .clip(CircleShape)
      .background(if (selected) cs.secondaryContainer else Color.Transparent)
      .clickable(onClick = onClick)
      .semantics { contentDescription = "$label tab" },
    contentAlignment = Alignment.Center,
  ) {
    if (selected) {
      Row(
        modifier = Modifier
          .height(44.dp)
          .padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box {
          Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(19.dp))
          if (badgeCount > 0) {
            BadgeDot(
              count = badgeCount,
              color = sem.amber,
              modifier = Modifier
                .align(Alignment.TopEnd)
                .offset(x = 5.dp, y = (-6).dp),
            )
          }
        }
        Spacer(Modifier.width(if (badgeCount > 0) 9.dp else 6.dp))
        Text(
          text = label,
          style = MaterialTheme.typography.labelMediumEmphasized,
          color = fg,
          maxLines = 1,
          softWrap = false,
        )
      }
    } else {
      Column(
        modifier = Modifier
          .height(44.dp)
          .padding(horizontal = 10.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Box {
          Icon(icon, contentDescription = null, tint = fg, modifier = Modifier.size(19.dp))
          if (badgeCount > 0) {
            BadgeDot(
              count = badgeCount,
              color = sem.amber,
              modifier = Modifier
                .align(Alignment.TopEnd)
                .offset(x = 6.dp, y = (-5).dp),
            )
          }
        }
        Text(
          text = label,
          fontSize = 10.sp,
          lineHeight = 12.sp,
          fontWeight = FontWeight.Medium,
          color = fg,
          maxLines = 1,
          softWrap = false,
        )
      }
    }
  }
}

@Composable
private fun BadgeDot(
  count: Int,
  color: Color,
  modifier: Modifier = Modifier,
) {
  Box(
    modifier = modifier
      .size(15.dp)
      .clip(CircleShape)
      .background(color),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = count.coerceAtMost(9).toString(),
      fontSize = 9.sp,
      lineHeight = 10.sp,
      fontWeight = FontWeight.Bold,
      color = Color(0xFF1A1100),
      maxLines = 1,
    )
  }
}
