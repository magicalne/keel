package dev.keel.app.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.keel.app.ui.theme.LocalKeelSemantics

private sealed interface MdBlock {
  data class CodeBlock(val language: String, val code: String) : MdBlock
  data class Heading(val level: Int, val text: String) : MdBlock
  data class BulletItem(val marker: String, val text: String) : MdBlock
  data class Paragraph(val text: String) : MdBlock
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
  val lines = raw.replace("\r\n", "\n").split("\n")
  val blocks = mutableListOf<MdBlock>()
  val paragraphBuf = mutableListOf<String>()
  var inFence = false
  var fenceLang = ""
  val codeBuf = mutableListOf<String>()

  fun flushParagraph() {
    if (paragraphBuf.isNotEmpty()) {
      blocks += MdBlock.Paragraph(paragraphBuf.joinToString("\n"))
      paragraphBuf.clear()
    }
  }

  for (line in lines) {
    val trimmed = line.trimStart()
    if (trimmed.startsWith("```")) {
      if (inFence) {
        blocks += MdBlock.CodeBlock(fenceLang, codeBuf.joinToString("\n"))
        codeBuf.clear()
        fenceLang = ""
        inFence = false
      } else {
        flushParagraph()
        fenceLang = trimmed.removePrefix("```").trim()
        inFence = true
      }
      continue
    }
    if (inFence) {
      codeBuf += line
      continue
    }
    if (trimmed.isEmpty()) {
      flushParagraph()
      continue
    }
    val headingMatch = Regex("^(#{1,3})\\s+(.+)$").find(trimmed)
    if (headingMatch != null) {
      flushParagraph()
      blocks += MdBlock.Heading(headingMatch.groupValues[1].length, headingMatch.groupValues[2])
      continue
    }
    val bulletMatch = Regex("^([-*•]|\\d+\\.)\\s+(.+)$").find(trimmed)
    if (bulletMatch != null) {
      flushParagraph()
      val marker = if (bulletMatch.groupValues[1].endsWith(".")) bulletMatch.groupValues[1] else "•"
      blocks += MdBlock.BulletItem(marker, bulletMatch.groupValues[2])
      continue
    }
    paragraphBuf += line
  }

  if (inFence && codeBuf.isNotEmpty()) {
    blocks += MdBlock.CodeBlock(fenceLang, codeBuf.joinToString("\n"))
  }
  flushParagraph()
  return blocks
}

private fun formatInlineMarkdown(
  raw: String,
  codeBg: Color,
  codeFg: Color,
): AnnotatedString = buildAnnotatedString {
  var i = 0
  val n = raw.length
  while (i < n) {
    when {
      raw[i] == '`' -> {
        val end = raw.indexOf('`', startIndex = i + 1)
        if (end > i + 1) {
          val content = raw.substring(i + 1, end)
          val start = length
          append(" ")
          append(content)
          append(" ")
          addStyle(
            SpanStyle(
              fontFamily = FontFamily.Monospace,
              background = codeBg,
              color = codeFg,
            ),
            start,
            length,
          )
          i = end + 1
        } else {
          append(raw[i])
          i++
        }
      }
      raw.startsWith("**", i) -> {
        val end = raw.indexOf("**", startIndex = i + 2)
        if (end > i + 2) {
          val start = length
          append(raw.substring(i + 2, end))
          addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), start, length)
          i = end + 2
        } else {
          append(raw[i])
          i++
        }
      }
      raw[i] == '*' && i + 1 < n && !raw[i + 1].isWhitespace() -> {
        val end = raw.indexOf('*', startIndex = i + 1)
        if (end > i + 1) {
          val start = length
          append(raw.substring(i + 1, end))
          addStyle(SpanStyle(fontStyle = FontStyle.Italic), start, length)
          i = end + 1
        } else {
          append(raw[i])
          i++
        }
      }
      else -> {
        append(raw[i])
        i++
      }
    }
  }
}

@Composable
fun KeelMarkdownText(
  text: String,
  modifier: Modifier = Modifier,
  textColor: Color = MaterialTheme.colorScheme.onBackground,
) {
  val cs = MaterialTheme.colorScheme
  val sem = LocalKeelSemantics.current
  val blocks = remember(text) { parseMarkdownBlocks(text) }

  Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(7.dp)) {
    for (block in blocks) {
      when (block) {
        is MdBlock.CodeBlock -> Surface(
          shape = RoundedCornerShape(12.dp),
          color = cs.surfaceContainerLowest,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(modifier = Modifier.padding(vertical = 8.dp)) {
            if (block.language.isNotBlank()) {
              Text(
                text = block.language,
                style = MaterialTheme.typography.labelSmall,
                color = cs.onSurfaceVariant,
                fontFamily = FontFamily.Monospace,
                modifier = Modifier.padding(horizontal = 12.dp),
              )
              Spacer(Modifier.height(4.dp))
            }
            Text(
              text = block.code,
              style = MaterialTheme.typography.labelMedium,
              color = sem.cyan,
              fontFamily = FontFamily.Monospace,
              modifier = Modifier
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp),
            )
          }
        }
        is MdBlock.Heading -> {
          val style = when (block.level) {
            1 -> MaterialTheme.typography.titleLargeEmphasized
            2 -> MaterialTheme.typography.titleMediumEmphasized
            else -> MaterialTheme.typography.titleSmallEmphasized
          }
          Text(
            text = formatInlineMarkdown(block.text, cs.surfaceContainerHigh, sem.cyan),
            style = style,
            color = textColor,
          )
        }
        is MdBlock.BulletItem -> Row(modifier = Modifier.fillMaxWidth()) {
          Text(
            text = block.marker,
            style = MaterialTheme.typography.bodyLarge,
            color = cs.primary,
            fontWeight = FontWeight.SemiBold,
          )
          Spacer(Modifier.width(8.dp))
          Text(
            text = formatInlineMarkdown(block.text, cs.surfaceContainerHigh, sem.cyan),
            style = MaterialTheme.typography.bodyLarge,
            color = textColor,
            modifier = Modifier.weight(1f),
          )
        }
        is MdBlock.Paragraph -> Text(
          text = formatInlineMarkdown(block.text, cs.surfaceContainerHigh, sem.cyan),
          style = MaterialTheme.typography.bodyLarge,
          color = textColor,
        )
      }
    }
  }
}
