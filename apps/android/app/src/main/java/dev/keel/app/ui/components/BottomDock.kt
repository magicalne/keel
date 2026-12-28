package dev.keel.app.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.protocol.RepoRecordDto
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import dev.keel.app.voice.DictationUiState
import kotlin.math.roundToInt

/**
 * Always-visible chat composer for Keel's Chat-First Android ADE.
 * Option A inline Hold-to-Dictate: press & hold the inline mic OR anywhere on
 * the empty input pill to dictate straight into `draft` (slide left to cancel).
 * Right button shows Meta Live Voice (only in Meta chat), Send (with draft), or Stop (busy).
 */
@Composable
fun KeelChatComposer(
  draft: String,
  placeholder: String,
  isBusy: Boolean,
  isMeta: Boolean = true,
  dictation: DictationUiState = DictationUiState(),
  repos: List<RepoRecordDto>,
  recentRepoIds: Set<String>,
  canDiff: Boolean,
  onDraftChange: (String) -> Unit,
  onSendText: () -> Unit,
  onStartVoice: () -> Unit,
  onAbort: () -> Unit,
  onDictationStart: () -> Unit = {},
  onDictationCancelChange: (Boolean) -> Unit = {},
  onDictationEnd: () -> Unit = {},
  onDictationCancel: () -> Unit = {},
  onOpenModelConfig: () -> Unit,
  onOpenDiff: () -> Unit,
  onOpenMissions: () -> Unit,
  onCompactSession: () -> Unit,
  onNewSession: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val density = LocalDensity.current
  val haptics = LocalHapticFeedback.current
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  var actionsOpen by remember { mutableStateOf(false) }
  val focusRequester = remember { FocusRequester() }
  var pillWidthPx by remember { mutableIntStateOf(0) }

  val latestDraft by rememberUpdatedState(draft)
  val latestDictation by rememberUpdatedState(dictation)
  val latestOnStart by rememberUpdatedState(onDictationStart)
  val latestOnCancelChange by rememberUpdatedState(onDictationCancelChange)
  val latestOnEnd by rememberUpdatedState(onDictationEnd)
  val latestOnCancel by rememberUpdatedState(onDictationCancel)
  val latestPillWidthPx by rememberUpdatedState(pillWidthPx)
  val micZonePx = with(density) { 48.dp.toPx() }
  val cancelThresholdPx = with(density) { 72.dp.toPx() }

  Surface(
    color = cs.background,
    modifier = modifier
      .fillMaxWidth()
      .imePadding()
      .navigationBarsPadding(),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      // Dynamic slash command chips
      if (draft.startsWith("/")) {
        val quick = listOf("/model", "/diff", "/missions", "/new", "/compact", "/meta")
          .filter { draft.trim() == "/" || it.startsWith(draft.trim().lowercase()) }
        if (quick.isNotEmpty()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            for (cmd in quick) {
              Surface(
                onClick = {
                  onDraftChange("$cmd")
                  onSendText()
                },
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
        // Dynamic @repo mention chips — prioritized (@meta, active/recent repos first, capped at 12)
        val atMatch = Regex("(?:^|\\s)(@([^\\s]*))$").find(draft)
        if (atMatch != null) {
          val token = atMatch.groupValues[1]
          val query = atMatch.groupValues[2].lowercase()
          val orderedRepos = remember(repos, recentRepoIds) {
            repos.sortedWith(
              compareByDescending<RepoRecordDto> { it.active }
                .thenByDescending { it.id in recentRepoIds }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name },
            )
          }
          val chips = buildList {
            if (query.isEmpty() || "meta".contains(query)) add("@meta")
            for (r in orderedRepos) {
              val matches = query.isEmpty() ||
                r.name.lowercase().contains(query) ||
                (r.aliases?.any { it.lowercase().contains(query) } == true)
              if (matches) add("@${r.name}")
              if (size >= 12) break
            }
          }
          if (chips.isNotEmpty()) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              for (chip in chips) {
                Surface(
                  onClick = {
                    val replaceAt = draft.length - token.length
                    onDraftChange(draft.substring(0, replaceAt) + "$chip ")
                    runCatching { focusRequester.requestFocus() }
                  },
                  shape = CircleShape,
                  color = if (chip == "@meta") sem.amberContainer else cs.primaryContainer,
                ) {
                  Text(
                    text = chip,
                    style = MaterialTheme.typography.labelMedium,
                    color = if (chip == "@meta") sem.onAmberContainer else cs.onPrimaryContainer,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                  )
                }
              }
            }
          }
        }
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box {
          FilledTonalIconButton(
            onClick = { actionsOpen = true },
            colors = IconButtonDefaults.filledTonalIconButtonColors(
              containerColor = cs.surfaceContainerHigh,
              contentColor = cs.onSurface,
            ),
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Quick actions" },
          ) {
            Icon(KeelIcons.Plus, contentDescription = null, modifier = Modifier.size(20.dp))
          }
          DropdownMenu(
            expanded = actionsOpen,
            onDismissRequest = { actionsOpen = false },
          ) {
            DropdownMenuItem(
              text = { Text("Model & Effort") },
              onClick = {
                actionsOpen = false
                onOpenModelConfig()
              },
            )
            if (canDiff) {
              DropdownMenuItem(
                text = { Text("Diff & Ship") },
                onClick = {
                  actionsOpen = false
                  onOpenDiff()
                },
              )
            }
            DropdownMenuItem(
              text = { Text("Mention @repo") },
              onClick = {
                actionsOpen = false
                val prefix = if (draft.isEmpty() || draft.endsWith(" ")) draft else "$draft "
                onDraftChange("$prefix@")
                runCatching { focusRequester.requestFocus() }
              },
            )
            DropdownMenuItem(
              text = { Text("Missions & Activity") },
              onClick = {
                actionsOpen = false
                onOpenMissions()
              },
            )
            HorizontalDivider()
            DropdownMenuItem(
              text = { Text("Compact session") },
              onClick = {
                actionsOpen = false
                onCompactSession()
              },
            )
            DropdownMenuItem(
              text = { Text("New session") },
              onClick = {
                actionsOpen = false
                onNewSession()
              },
            )
          }
        }

        val pillBg = when {
          dictation.recording && dictation.cancelling -> sem.dangerContainer
          dictation.recording -> cs.primaryContainer
          dictation.transcribing -> cs.surfaceContainerHighest
          else -> cs.surfaceContainerHigh
        }
        val pillBorder = when {
          dictation.recording && dictation.cancelling -> BorderStroke(1.5.dp, sem.danger)
          dictation.recording -> BorderStroke(1.5.dp, cs.primary)
          else -> null
        }

        Surface(
          shape = CircleShape,
          color = pillBg,
          border = pillBorder,
          modifier = Modifier
            .weight(1f)
            .onSizeChanged { pillWidthPx = it.width }
            .pointerInput(Unit) {
              awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                if (latestDictation.transcribing || latestDictation.recording) return@awaitEachGesture
                val width = latestPillWidthPx
                val inMicZone = width > 0 && down.position.x >= (width - micZonePx)
                val shouldHoldEmpty = !inMicZone && latestDraft.isEmpty()
                if (!inMicZone && !shouldHoldEmpty) return@awaitEachGesture

                val startedHold = if (inMicZone) {
                  down.consume()
                  true
                } else {
                  val slop = viewConfiguration.touchSlop
                  val earlyExit = withTimeoutOrNull(220L) {
                    while (true) {
                      val ev = awaitPointerEvent(PointerEventPass.Initial)
                      val ch = ev.changes.firstOrNull { it.id == down.id }
                        ?: return@withTimeoutOrNull true
                      if (!ch.pressed) return@withTimeoutOrNull true
                      val dx = ch.position.x - down.position.x
                      val dy = ch.position.y - down.position.y
                      if ((dx * dx + dy * dy) > (slop * slop)) {
                        return@withTimeoutOrNull true
                      }
                    }
                  }
                  earlyExit == null
                }
                if (!startedHold) return@awaitEachGesture

                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                focusManager.clearFocus()
                keyboardController?.hide()
                latestOnStart()

                var cancelling = false
                while (true) {
                  val ev = awaitPointerEvent(PointerEventPass.Initial)
                  val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                  ch.consume()
                  if (!ch.pressed) {
                    if (cancelling) latestOnCancel() else latestOnEnd()
                    break
                  }
                  val nextCancel = (ch.position.x - down.position.x) < -cancelThresholdPx
                  if (nextCancel != cancelling) {
                    cancelling = nextCancel
                    latestOnCancelChange(nextCancel)
                  }
                }
              }
            },
        ) {
          when {
            dictation.recording -> {
              val sec = (dictation.elapsedMs / 1000L).coerceAtLeast(0L)
              val timerText = "${sec / 60}:${(sec % 60).toString().padStart(2, '0')}"
              val accentColor = if (dictation.cancelling) sem.danger else cs.primary
              val textColor = if (dictation.cancelling) sem.onDangerContainer else cs.onPrimaryContainer
              val infinite = rememberInfiniteTransition(label = "dictationPulse")
              val dotAlpha by infinite.animateFloat(
                initialValue = 1f,
                targetValue = 0.35f,
                animationSpec = infiniteRepeatable(tween(520), RepeatMode.Reverse),
                label = "dotAlpha",
              )
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(horizontal = 14.dp, vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Box(
                  modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(sem.danger.copy(alpha = dotAlpha)),
                )
                Text(
                  text = timerText,
                  style = MaterialTheme.typography.labelMedium,
                  fontFamily = FontFamily.Monospace,
                  fontWeight = FontWeight.SemiBold,
                  color = textColor,
                )
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(2.dp),
                  modifier = Modifier.height(18.dp),
                ) {
                  val weights = listOf(0.45f, 0.85f, 1.0f, 0.65f, 0.8f)
                  for (w in weights) {
                    val hDp = (5f + 13f * (dictation.rmsLevel * w).coerceIn(0f, 1f)).roundToInt().dp
                    Box(
                      modifier = Modifier
                        .width(2.5.dp)
                        .height(hDp)
                        .clip(CircleShape)
                        .background(accentColor),
                    )
                  }
                }
                Spacer(Modifier.weight(1f))
                Text(
                  text = if (dictation.cancelling) "Release to cancel" else "← Slide to cancel",
                  style = MaterialTheme.typography.labelSmall,
                  color = textColor.copy(alpha = if (dictation.cancelling) 1f else 0.85f),
                  maxLines = 1,
                )
              }
            }
            dictation.transcribing -> {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                CircularProgressIndicator(
                  modifier = Modifier.size(14.dp),
                  strokeWidth = 2.dp,
                  color = cs.primary,
                )
                Text(
                  text = "Transcribing…",
                  style = MaterialTheme.typography.bodyMedium,
                  color = cs.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
            else -> {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(start = 16.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Box(
                  modifier = Modifier
                    .weight(1f)
                    .padding(vertical = 7.dp),
                  contentAlignment = Alignment.CenterStart,
                ) {
                  if (draft.isEmpty()) {
                    Text(
                      text = placeholder,
                      style = MaterialTheme.typography.bodyLarge,
                      color = cs.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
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
                        if (draft.isNotBlank()) onSendText()
                      },
                    ),
                    maxLines = 4,
                    modifier = Modifier
                      .fillMaxWidth()
                      .focusRequester(focusRequester)
                      .semantics { contentDescription = "Message input" },
                  )
                }
                Box(
                  contentAlignment = Alignment.Center,
                  modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .semantics { contentDescription = "Hold to dictate" },
                ) {
                  Icon(
                    KeelIcons.Mic,
                    contentDescription = null,
                    tint = cs.onSurfaceVariant,
                    modifier = Modifier.size(18.dp),
                  )
                }
              }
            }
          }
        }

        when {
          draft.isNotBlank() -> Surface(
            onClick = onSendText,
            shape = CircleShape,
            color = cs.primary,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Send message" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.Send, contentDescription = null, tint = cs.onPrimary, modifier = Modifier.size(19.dp))
            }
          }
          isBusy -> Surface(
            onClick = onAbort,
            shape = CircleShape,
            color = sem.dangerContainer,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Stop agent" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.Stop, contentDescription = null, tint = sem.danger, modifier = Modifier.size(18.dp))
            }
          }
          isMeta -> Surface(
            onClick = onStartVoice,
            shape = CircleShape,
            color = cs.primary,
            modifier = Modifier
              .size(44.dp)
              .semantics { contentDescription = "Start Meta live voice" },
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(KeelIcons.LiveVoice, contentDescription = null, tint = cs.onPrimary, modifier = Modifier.size(20.dp))
            }
          }
        }
      }
    }
  }
}
