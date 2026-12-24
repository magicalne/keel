package dev.keel.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.toShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.keel.app.ui.theme.KeelIcons
import dev.keel.app.ui.theme.LocalKeelSemantics

@Composable
fun PairingScreen(
  errorMessage: String?,
  onPastePairLink: (String) -> Unit,
  onScanQr: () -> Unit,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  var linkText by remember { mutableStateOf("") }

  Column(
    modifier = Modifier
      .fillMaxSize()
      .background(cs.background)
      .padding(horizontal = 24.dp),
    verticalArrangement = Arrangement.Center,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Box(
      modifier = Modifier
        .size(88.dp)
        .clip(MaterialShapes.Cookie9Sided.toShape())
        .background(cs.primaryContainer),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        KeelIcons.KeelMark,
        contentDescription = null,
        tint = cs.onPrimaryContainer,
        modifier = Modifier.size(38.dp),
      )
    }

    Spacer(Modifier.height(22.dp))
    Text(
      text = "Keel",
      style = MaterialTheme.typography.headlineMediumEmphasized,
      color = cs.onBackground,
    )
    Spacer(Modifier.height(6.dp))
    Text(
      text = "Pair with your PC control plane on the local network",
      style = MaterialTheme.typography.bodyMedium,
      color = cs.onSurfaceVariant,
      textAlign = TextAlign.Center,
    )

    Spacer(Modifier.height(36.dp))
    Button(
      onClick = onScanQr,
      shape = CircleShape,
      modifier = Modifier
        .fillMaxWidth()
        .height(56.dp)
        .semantics { contentDescription = "Scan pairing QR code" },
    ) {
      Text("Scan pairing QR code", style = MaterialTheme.typography.titleSmallEmphasized)
    }

    Spacer(Modifier.height(24.dp))
    Text(
      text = "OR PASTE PAIR LINK",
      style = MaterialTheme.typography.labelSmallEmphasized,
      color = cs.onSurfaceVariant,
    )
    Spacer(Modifier.height(10.dp))

    Surface(
      shape = RoundedCornerShape(20.dp),
      color = cs.surfaceContainerHigh,
      modifier = Modifier.fillMaxWidth(),
    ) {
      Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 16.dp)) {
        if (linkText.isEmpty()) {
          Text(
            text = "http://192.168.1.42:8790/?pair=…",
            style = MaterialTheme.typography.bodyMedium,
            color = cs.onSurfaceVariant.copy(alpha = 0.7f),
            fontFamily = FontFamily.Monospace,
          )
        }
        BasicTextField(
          value = linkText,
          onValueChange = { linkText = it },
          textStyle = MaterialTheme.typography.bodyMedium.copy(color = cs.onSurface, fontFamily = FontFamily.Monospace),
          cursorBrush = SolidColor(cs.primary),
          singleLine = true,
          modifier = Modifier
            .fillMaxWidth()
            .semantics { contentDescription = "Pair link input" },
        )
      }
    }

    if (!errorMessage.isNullOrBlank()) {
      Spacer(Modifier.height(10.dp))
      Text(errorMessage, style = MaterialTheme.typography.labelMedium, color = sem.danger)
    }

    Spacer(Modifier.height(14.dp))
    FilledTonalButton(
      onClick = { onPastePairLink(linkText) },
      shape = CircleShape,
      modifier = Modifier
        .fillMaxWidth()
        .height(52.dp)
        .semantics { contentDescription = "Connect" },
    ) {
      Text("Connect", style = MaterialTheme.typography.titleSmallEmphasized)
    }

    Spacer(Modifier.height(28.dp))
    Text(
      text = "LAN-only · Credentials never leave your PC",
      style = MaterialTheme.typography.labelMedium,
      color = cs.onSurfaceVariant,
    )
  }
}
