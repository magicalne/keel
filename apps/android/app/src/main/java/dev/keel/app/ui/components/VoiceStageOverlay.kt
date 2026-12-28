package dev.keel.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.graphics.shapes.Morph
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics
import dev.keel.app.ui.theme.MorphPolygonShape
import dev.keel.app.voice.VoiceUiState

@Composable
fun VoiceStageOverlay(
  voice: VoiceUiState,
  ttsMuted: Boolean,
  lastAssistantReply: String?,
  pendingApprovalSummary: String?,
  onApproveQuick: () -> Unit,
  onToggleMute: () -> Unit,
  onInterrupt: () -> Unit,
  onCommit: () -> Unit = {},
  onClose: () -> Unit,
  onReconnect: () -> Unit = {},
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val orbColor = when {
    voice.state == "reconnecting" || voice.state == "connecting" -> sem.amber
    !voice.error.isNullOrBlank() -> sem.amber
    voice.state == "speaking" -> sem.emerald
    voice.state == "thinking" -> sem.cyan
    else -> cs.primary
  }
  val onOrbColor = when {
    voice.state == "reconnecting" || voice.state == "connecting" -> Color(0xFF1A1100)
    !voice.error.isNullOrBlank() -> Color(0xFF1A1100)
    voice.state == "speaking" -> Color(0xFF042612)
    voice.state == "thinking" -> Color(0xFF002A3C)
    else -> cs.onPrimary
  }
  val stateLabel = when {
    voice.state == "reconnecting" -> "RECONNECTING…"
    voice.state == "connecting" -> "CONNECTING…"
    !voice.error.isNullOrBlank() -> voice.error
    voice.state == "speaking" -> "SPEAKING · JUST SPEAK TO INTERRUPT"
    voice.state == "thinking" -> "THINKING"
    voice.mode == "vad" && voice.state == "listening" && voice.vadSpeaking -> "CAPTURING…"
    voice.mode == "vad" && voice.state == "listening" && voice.hasPendingTurn ->
      "WAITING FOR MORE · TAP SEND"
    else -> "LISTENING"
  }

  val morph = remember { Morph(MaterialShapes.Cookie9Sided, MaterialShapes.SoftBurst) }
  val infinite = rememberInfiniteTransition(label = "voiceOrb")
  val morphProgress by infinite.animateFloat(
    initialValue = 0f,
    targetValue = 1f,
    animationSpec = infiniteRepeatable(tween(2400), RepeatMode.Reverse),
    label = "morphProgress",
  )
  val orbRotation by infinite.animateFloat(
    initialValue = 0f,
    targetValue = 360f,
    animationSpec = infiniteRepeatable(tween(18000, easing = LinearEasing), RepeatMode.Restart),
    label = "orbRotation",
  )
  val haloScale = 1f + (voice.rmsLevel * 0.18f)
  val coreScale = 0.96f + (voice.rmsLevel * 0.14f)

  Column(
    modifier = Modifier
      .fillMaxSize()
      .background(cs.background)
      .statusBarsPadding()
      .navigationBarsPadding()
      .padding(horizontal = 24.dp, vertical = 16.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    // Header
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = "Meta Live Voice",
          style = MaterialTheme.typography.titleLargeEmphasized,
          color = cs.onBackground,
        )
        Text(
          text = "PC Local · ${voice.engineLabel}",
          style = MaterialTheme.typography.labelMedium,
          color = cs.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      FilledTonalIconButton(
        onClick = onClose,
        colors = IconButtonDefaults.filledTonalIconButtonColors(
          containerColor = cs.surfaceContainerHigh,
          contentColor = cs.onSurfaceVariant,
        ),
        modifier = Modifier
          .size(44.dp)
          .semantics { contentDescription = "Close voice stage" },
      ) {
        Icon(KeelIcons.Close, contentDescription = null, modifier = Modifier.size(18.dp))
      }
    }

    Spacer(Modifier.weight(1f))

    // Expressive Shape-Morphing Acoustic Orb
    Box(
      contentAlignment = Alignment.Center,
      modifier = Modifier
        .size(230.dp)
        .clickable(enabled = voice.state == "speaking", onClick = onInterrupt),
    ) {
      Box(
        modifier = Modifier
          .size(212.dp)
          .scale(haloScale)
          .rotate(-orbRotation * 0.35f)
          .clip(MaterialShapes.VerySunny.toShape())
          .background(orbColor.copy(alpha = 0.14f)),
      )
      Box(
        modifier = Modifier
          .size(132.dp)
          .scale(coreScale)
          .rotate(orbRotation)
          .clip(MorphPolygonShape(morph, morphProgress))
          .background(orbColor),
      )
      Icon(
        KeelIcons.LiveVoice,
        contentDescription = null,
        tint = onOrbColor,
        modifier = Modifier.size(38.dp),
      )
    }

    Spacer(Modifier.height(22.dp))
    Text(
      text = stateLabel,
      style = MaterialTheme.typography.labelLargeEmphasized,
      color = orbColor,
    )
    Spacer(Modifier.height(10.dp))
    LinearWavyProgressIndicator(
      modifier = Modifier.width(148.dp),
      color = orbColor,
      trackColor = orbColor.copy(alpha = 0.20f),
    )

    Spacer(Modifier.height(24.dp))
    val caption = if (voice.committedCaption.isNotBlank() || voice.tentativeCaption.isNotBlank()) {
      buildAnnotatedString {
        withStyle(SpanStyle(color = cs.onBackground, fontWeight = FontWeight.SemiBold)) {
          append(voice.committedCaption)
        }
        if (voice.tentativeCaption.isNotBlank()) {
          append(" ")
          withStyle(SpanStyle(color = cs.onSurfaceVariant)) {
            append(voice.tentativeCaption)
          }
        }
      }
    } else {
      buildAnnotatedString {
        withStyle(SpanStyle(color = cs.onSurfaceVariant)) {
          append("Speak naturally — Meta listens hands-free and handles your repos.")
        }
      }
    }
    Text(
      text = caption,
      style = MaterialTheme.typography.headlineSmallEmphasized,
      textAlign = TextAlign.Center,
      modifier = Modifier.padding(horizontal = 8.dp),
    )

    if (!lastAssistantReply.isNullOrBlank()) {
      val cleanReply = remember(lastAssistantReply) {
        lastAssistantReply
          .replace("```", " ")
          .replace("`", "")
          .replace("**", "")
          .replace(Regex("^#+\\s*", RegexOption.MULTILINE), "")
          .trim()
      }
      Spacer(Modifier.height(14.dp))
      Text(
        text = cleanReply.take(140),
        style = MaterialTheme.typography.bodyMedium,
        color = cs.onSurfaceVariant.copy(alpha = 0.85f),
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(horizontal = 12.dp),
      )
    }

    Spacer(Modifier.weight(1f))

    if (!pendingApprovalSummary.isNullOrBlank()) {
      Surface(
        shape = RoundedCornerShape(22.dp),
        color = sem.amberContainer,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Icon(KeelIcons.Shield, contentDescription = null, tint = sem.amber, modifier = Modifier.size(20.dp))
          Spacer(Modifier.width(10.dp))
          Text(
            text = pendingApprovalSummary,
            style = MaterialTheme.typography.bodyMedium,
            color = sem.onAmberContainer,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.weight(1f),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
          Spacer(Modifier.width(10.dp))
          Button(
            onClick = onApproveQuick,
            shape = CircleShape,
            colors = ButtonDefaults.buttonColors(
              containerColor = sem.amber,
              contentColor = Color(0xFF1A1100),
            ),
          ) {
            Text("Approve", style = MaterialTheme.typography.labelLargeEmphasized)
          }
        }
      }
      Spacer(Modifier.height(20.dp))
    }

    Row(
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      FilledTonalButton(
        onClick = onToggleMute,
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        modifier = Modifier.height(54.dp),
      ) {
        Text(if (ttsMuted) "Muted" else "Audio On", style = MaterialTheme.typography.labelLarge)
      }
      if (voice.state == "reconnecting" || !voice.error.isNullOrBlank()) {
        FilledTonalButton(
          onClick = onReconnect,
          shape = CircleShape,
          modifier = Modifier.height(54.dp),
        ) {
          Text("Reconnect now", style = MaterialTheme.typography.titleSmallEmphasized)
        }
      } else if (voice.state == "speaking") {
        FilledTonalButton(
          onClick = onInterrupt,
          shape = CircleShape,
          modifier = Modifier.height(54.dp),
        ) {
          Text("Stop speaking", style = MaterialTheme.typography.titleSmallEmphasized)
        }
      } else if (voice.state == "listening" && voice.hasPendingTurn) {
        FilledTonalButton(
          onClick = onCommit,
          shape = CircleShape,
          modifier = Modifier.height(54.dp),
        ) {
          Text("Send now", style = MaterialTheme.typography.titleSmallEmphasized)
        }
      }
      Box(
        modifier = Modifier
          .size(64.dp)
          .clip(MaterialShapes.Cookie4Sided.toShape())
          .background(sem.dangerContainer)
          .clickable(onClick = onClose)
          .semantics { contentDescription = "End voice" },
        contentAlignment = Alignment.Center,
      ) {
        Icon(KeelIcons.Stop, contentDescription = null, tint = sem.danger, modifier = Modifier.size(24.dp))
      }
    }
    Spacer(Modifier.height(8.dp))
  }
}
