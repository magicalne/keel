package dev.keel.app.ui.components

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.keel.app.data.LinkStatus
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

@Composable
fun KeelTopBar(
  title: String,
  machineName: String,
  linkStatus: LinkStatus,
  onOpenSettings: () -> Unit,
  onOpenWorkspace: (() -> Unit)? = null,
  subtitle: String? = null,
  modifier: Modifier = Modifier,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val isReconnecting = linkStatus == LinkStatus.CONNECTING
  val dotColor = when (linkStatus) {
    LinkStatus.CONNECTED -> sem.emerald
    LinkStatus.CONNECTING -> sem.amber
    LinkStatus.ERROR, LinkStatus.DISCONNECTED -> sem.danger
  }
  val pillLabel = when (linkStatus) {
    LinkStatus.CONNECTED -> machineName
    LinkStatus.CONNECTING -> "reconnecting…"
    LinkStatus.ERROR, LinkStatus.DISCONNECTED -> "offline"
  }

  val pulse = rememberInfiniteTransition(label = "linkPulse")
  val dotAlpha by pulse.animateFloat(
    initialValue = 1f,
    targetValue = if (isReconnecting) 0.35f else 1f,
    animationSpec = infiniteRepeatable(tween(700), RepeatMode.Reverse),
    label = "linkAlpha",
  )

  Row(
    modifier = modifier
      .fillMaxWidth()
      .height(64.dp)
      .background(cs.background)
      .padding(horizontal = 16.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      modifier = Modifier
        .size(36.dp)
        .clip(MaterialShapes.Cookie4Sided.toShape())
        .background(cs.primaryContainer),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        imageVector = KeelIcons.KeelMark,
        contentDescription = null,
        tint = cs.onPrimaryContainer,
        modifier = Modifier.size(18.dp),
      )
    }
    Spacer(Modifier.width(12.dp))
    Column(
      modifier = Modifier
        .weight(1f)
        .then(if (onOpenWorkspace != null) Modifier.clickable(onClick = onOpenWorkspace) else Modifier),
    ) {
      Text(
        text = title,
        style = MaterialTheme.typography.titleLargeEmphasized,
        color = cs.onBackground,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (!subtitle.isNullOrBlank()) {
        Text(
          text = subtitle,
          style = MaterialTheme.typography.labelSmall,
          color = cs.onSurfaceVariant,
          fontFamily = FontFamily.Monospace,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }

    // Borderless tonal connection chip -> opens M3 ModalBottomSheet settings
    Surface(
      onClick = onOpenSettings,
      shape = CircleShape,
      color = cs.surfaceContainerHigh,
      modifier = Modifier.semantics { contentDescription = "Connection and settings" },
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier
            .size(8.dp)
            .alpha(dotAlpha)
            .clip(CircleShape)
            .background(dotColor),
        )
        Spacer(Modifier.width(8.dp))
        Text(
          text = pillLabel,
          style = MaterialTheme.typography.labelMedium,
          color = if (linkStatus == LinkStatus.CONNECTED) cs.onSurfaceVariant else dotColor,
          fontFamily = FontFamily.Monospace,
        )
      }
    }
  }
}
