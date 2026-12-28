package dev.keel.app.ui.theme

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/**
 * Crisp 24dp geometric vector icons — zero external icon pack dependency,
 * zero raw Unicode glyph hacks.
 */
object KeelIcons {
  private fun strokeIcon(name: String, block: ImageVector.Builder.() -> Unit): ImageVector =
    ImageVector.Builder(
      name = name,
      defaultWidth = 24.dp,
      defaultHeight = 24.dp,
      viewportWidth = 24f,
      viewportHeight = 24f,
    ).apply(block).build()

  val KeelMark: ImageVector by lazy {
    strokeIcon("KeelMark") {
      // Split-keel + central diamond silhouette (synced with ic_stat_keel.xml / keel-mark-mono.svg)
      path(
        fill = SolidColor(Color.White),
        pathFillType = PathFillType.NonZero,
      ) {
        // Left keel wing
        moveTo(11.19f, 1.98f)
        lineTo(3.04f, 10.14f)
        lineTo(11.19f, 22.02f)
        lineTo(11.19f, 14.94f)
        lineTo(7.90f, 10.14f)
        lineTo(11.19f, 6.84f)
        close()
        // Right keel wing
        moveTo(12.81f, 1.98f)
        lineTo(20.96f, 10.14f)
        lineTo(12.81f, 22.02f)
        lineTo(12.81f, 14.94f)
        lineTo(16.10f, 10.14f)
        lineTo(12.81f, 6.84f)
        close()
        // Center diamond
        moveTo(12.00f, 7.87f)
        lineTo(14.27f, 10.14f)
        lineTo(12.00f, 13.43f)
        lineTo(9.73f, 10.14f)
        close()
      }
    }
  }

  val Now: ImageVector by lazy {
    strokeIcon("Now") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(3f, 12f)
        lineTo(7f, 12f)
        lineTo(10f, 5f)
        lineTo(14f, 19f)
        lineTo(17f, 12f)
        lineTo(21f, 12f)
      }
    }
  }

  val Talk: ImageVector by lazy {
    strokeIcon("Talk") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(5f, 5f)
        horizontalLineTo(19f)
        arcTo(2f, 2f, 0f, false, true, 21f, 7f)
        verticalLineTo(15f)
        arcTo(2f, 2f, 0f, false, true, 19f, 17f)
        horizontalLineTo(9f)
        lineTo(4f, 21f)
        verticalLineTo(7f)
        arcTo(2f, 2f, 0f, false, true, 6f, 5f)
        close()
      }
    }
  }

  val Feed: ImageVector by lazy {
    strokeIcon("Feed") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(13f, 2f)
        lineTo(4f, 14f)
        horizontalLineTo(12f)
        lineTo(11f, 22f)
        lineTo(20f, 10f)
        horizontalLineTo(12f)
        close()
      }
    }
  }

  val Mic: ImageVector by lazy {
    strokeIcon("Mic") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(12f, 3f)
        arcTo(3f, 3f, 0f, false, true, 15f, 6f)
        verticalLineTo(12f)
        arcTo(3f, 3f, 0f, false, true, 9f, 12f)
        verticalLineTo(6f)
        arcTo(3f, 3f, 0f, false, true, 12f, 3f)
        close()
        moveTo(5f, 11f)
        arcTo(7f, 7f, 0f, false, false, 19f, 11f)
        moveTo(12f, 18f)
        verticalLineTo(21f)
        moveTo(9f, 21f)
        horizontalLineTo(15f)
      }
    }
  }

  val LiveVoice: ImageVector by lazy {
    strokeIcon("LiveVoice") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2.2f,
        strokeLineCap = StrokeCap.Round,
      ) {
        moveTo(4f, 10f)
        verticalLineTo(14f)
        moveTo(8f, 6f)
        verticalLineTo(18f)
        moveTo(12f, 3f)
        verticalLineTo(21f)
        moveTo(16f, 7f)
        verticalLineTo(17f)
        moveTo(20f, 10f)
        verticalLineTo(14f)
      }
    }
  }

  val Keyboard: ImageVector by lazy {
    strokeIcon("Keyboard") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(3f, 7f)
        horizontalLineTo(21f)
        verticalLineTo(17f)
        horizontalLineTo(3f)
        close()
        moveTo(7f, 10.5f)
        horizontalLineTo(7.5f)
        moveTo(11f, 10.5f)
        horizontalLineTo(11.5f)
        moveTo(15f, 10.5f)
        horizontalLineTo(15.5f)
        moveTo(8f, 14f)
        horizontalLineTo(16f)
      }
    }
  }

  val Send: ImageVector by lazy {
    strokeIcon("Send") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2.2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(12f, 19f)
        verticalLineTo(5f)
        moveTo(6f, 11f)
        lineTo(12f, 5f)
        lineTo(18f, 11f)
      }
    }
  }

  val Shield: ImageVector by lazy {
    strokeIcon("Shield") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(12f, 3f)
        lineTo(19f, 6f)
        verticalLineTo(11.5f)
        curveTo(19f, 16f, 15.8f, 19.6f, 12f, 21f)
        curveTo(8.2f, 19.6f, 5f, 16f, 5f, 11.5f)
        verticalLineTo(6f)
        close()
        moveTo(12f, 9f)
        verticalLineTo(13f)
        moveTo(12f, 16f)
        horizontalLineTo(12.01f)
      }
    }
  }

  val Branch: ImageVector by lazy {
    strokeIcon("Branch") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(6f, 6f)
        moveToRelative(-2f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, 4f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, -4f, 0f)
        moveTo(18f, 7f)
        moveToRelative(-2f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, 4f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, -4f, 0f)
        moveTo(6f, 18f)
        moveToRelative(-2f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, 4f, 0f)
        arcToRelative(2f, 2f, 0f, true, false, -4f, 0f)
        moveTo(6f, 8f)
        verticalLineTo(16f)
        moveTo(18f, 9f)
        curveTo(18f, 13f, 12f, 13f, 6f, 15f)
      }
    }
  }

  val ChevronRight: ImageVector by lazy {
    strokeIcon("ChevronRight") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(9f, 6f)
        lineTo(15f, 12f)
        lineTo(9f, 18f)
      }
    }
  }

  val Back: ImageVector by lazy {
    strokeIcon("Back") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2.1f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(15f, 6f)
        lineTo(9f, 12f)
        lineTo(15f, 18f)
      }
    }
  }

  val Close: ImageVector by lazy {
    strokeIcon("Close") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2.1f,
        strokeLineCap = StrokeCap.Round,
      ) {
        moveTo(6f, 6f)
        lineTo(18f, 18f)
        moveTo(18f, 6f)
        lineTo(6f, 18f)
      }
    }
  }

  val Stop: ImageVector by lazy {
    strokeIcon("Stop") {
      path(fill = SolidColor(Color.White)) {
        moveTo(6f, 6f)
        horizontalLineTo(18f)
        verticalLineTo(18f)
        horizontalLineTo(6f)
        close()
      }
    }
  }

  val Check: ImageVector by lazy {
    strokeIcon("Check") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2.2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(5f, 12.5f)
        lineTo(10f, 17.5f)
        lineTo(19f, 7f)
      }
    }
  }

  val ArrowUpRight: ImageVector by lazy {
    strokeIcon("ArrowUpRight") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(7f, 17f)
        lineTo(17f, 7f)
        moveTo(9f, 7f)
        horizontalLineTo(17f)
        verticalLineTo(15f)
      }
    }
  }

  val Menu: ImageVector by lazy {
    strokeIcon("Menu") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
      ) {
        moveTo(4f, 7f)
        horizontalLineTo(20f)
        moveTo(4f, 12f)
        horizontalLineTo(16f)
        moveTo(4f, 17f)
        horizontalLineTo(20f)
      }
    }
  }

  val ChevronDown: ImageVector by lazy {
    strokeIcon("ChevronDown") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(6f, 9f)
        lineTo(12f, 15f)
        lineTo(18f, 9f)
      }
    }
  }

  val MoreVert: ImageVector by lazy {
    strokeIcon("MoreVert") {
      for (cy in listOf(5f, 12f, 19f)) {
        path(fill = SolidColor(Color.White)) {
          moveTo(12f, cy - 1.6f)
          arcTo(1.6f, 1.6f, 0f, true, true, 11.99f, cy - 1.6f)
          close()
        }
      }
    }
  }

  val Search: ImageVector by lazy {
    strokeIcon("Search") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(11f, 4.5f)
        arcTo(6.5f, 6.5f, 0f, true, false, 11f, 17.5f)
        arcTo(6.5f, 6.5f, 0f, true, false, 11f, 4.5f)
        close()
        moveTo(16f, 16f)
        lineTo(20f, 20f)
      }
    }
  }

  val Plus: ImageVector by lazy {
    strokeIcon("Plus") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 2f,
        strokeLineCap = StrokeCap.Round,
      ) {
        moveTo(12f, 5f)
        verticalLineTo(19f)
        moveTo(5f, 12f)
        horizontalLineTo(19f)
      }
    }
  }

  val Moon: ImageVector by lazy {
    strokeIcon("Moon") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
        strokeLineJoin = StrokeJoin.Round,
      ) {
        moveTo(20f, 14.5f)
        arcTo(8.5f, 8.5f, 0f, true, true, 9.5f, 4f)
        arcTo(6.5f, 6.5f, 0f, false, false, 20f, 14.5f)
        close()
      }
    }
  }

  val Filter: ImageVector by lazy {
    strokeIcon("Filter") {
      path(
        stroke = SolidColor(Color.White),
        strokeLineWidth = 1.9f,
        strokeLineCap = StrokeCap.Round,
      ) {
        moveTo(4f, 7f)
        horizontalLineTo(20f)
        moveTo(7f, 12f)
        horizontalLineTo(17f)
        moveTo(10f, 17f)
        horizontalLineTo(14f)
      }
    }
  }
}
