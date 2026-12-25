package dev.keel.app

import dev.keel.app.data.KeelStateReducer
import dev.keel.app.data.KeelUiState
import dev.keel.app.protocol.GoldenVectorsDto
import dev.keel.app.protocol.ServerProjectionEventDto
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProtocolGoldenTest {
  private val json = Json {
    ignoreUnknownKeys = false
    classDiscriminator = "type"
  }

  @Test
  fun goldenVectorsRoundTripCleanly() {
    val raw = javaClass.classLoader!!.getResource("golden/vectors.json")!!.readText()
    val decoded = json.decodeFromString<GoldenVectorsDto>(raw)
    assertEquals(1, decoded.schemaVersion)
    assertTrue(decoded.clientCommands.size >= 10)
    assertTrue(decoded.serverEvents.size >= 10)
    assertTrue(decoded.voiceClientFrames.size >= 5)
    assertTrue(decoded.voiceServerFrames.size >= 8)

    val reencoded = json.encodeToString(decoded)
    val again = json.decodeFromString<GoldenVectorsDto>(reencoded)
    assertEquals(decoded, again)
  }

  @Test
  fun reducerReconcilesSnapshotWithoutDuplicates() {
    val raw = javaClass.classLoader!!.getResource("golden/vectors.json")!!.readText()
    val decoded = json.decodeFromString<GoldenVectorsDto>(raw)
    val helloOk = decoded.serverEvents.first { it is ServerProjectionEventDto.HelloOk } as ServerProjectionEventDto.HelloOk

    val s1 = KeelStateReducer.reduce(KeelUiState(), helloOk)
    assertEquals(2, s1.tasks.size)
    assertEquals(1, s1.pendingApprovals.size)
    assertEquals(2, s1.chat.size)
    assertEquals("/workspace", s1.workspaceDir)
    assertEquals(1, s1.repos.size)
    assertEquals("keel", s1.activeRepo?.name)
    assertEquals(listOf("kiel"), s1.repos.first().aliases)
    assertEquals("meta", s1.voiceTarget)
    assertEquals("meta", s1.activeSessionId)
    assertEquals(1, s1.sessions.size)
    assertTrue(s1.models.isNotEmpty())
    assertTrue(s1.agents.isNotEmpty())

    // Replaying snapshot after reconnect must not duplicate chat entries, tasks, repos, or sessions.
    val s2 = KeelStateReducer.reduce(s1, helloOk)
    assertEquals(s1.chat.size, s2.chat.size)
    assertEquals(s1.tasks.size, s2.tasks.size)
    assertEquals(s1.pendingApprovals.size, s2.pendingApprovals.size)
    assertEquals(s1.repos.size, s2.repos.size)
    assertEquals(s1.sessions.size, s2.sessions.size)
  }

  @Test
  fun reducerUpdatesVoiceTargetFromSnapshot() {
    val raw = javaClass.classLoader!!.getResource("golden/vectors.json")!!.readText()
    val decoded = json.decodeFromString<GoldenVectorsDto>(raw)
    val helloOk = decoded.serverEvents.first { it is ServerProjectionEventDto.HelloOk } as ServerProjectionEventDto.HelloOk
    val s1 = KeelStateReducer.reduce(KeelUiState(), helloOk)
    val pinned = s1.copy()
    val updatedSnap = helloOk.snapshot.copy(voiceTarget = "repo-keel-1")
    val s2 = KeelStateReducer.reduce(pinned, ServerProjectionEventDto.StateSnapshotEvent(snapshot = updatedSnap))
    assertEquals("repo-keel-1", s2.voiceTarget)
  }

  @Test
  fun reducerClearsStreamingDeltasOnIdleAndError() {
    val withDelta = KeelStateReducer.reduce(
      KeelUiState(),
      ServerProjectionEventDto.ChatDelta(id = "m-1", delta = "partial ", role = "assistant"),
    )
    assertTrue(withDelta.streamingDeltas.isNotEmpty())

    val afterIdle = KeelStateReducer.reduce(
      withDelta,
      ServerProjectionEventDto.AgentStatus(
        state = "idle",
        statusText = "",
        activeTasks = 0,
        pendingApprovals = 0,
      ),
    )
    assertTrue(afterIdle.streamingDeltas.isEmpty())

    val afterError = KeelStateReducer.reduce(
      withDelta,
      ServerProjectionEventDto.AgentStatus(
        state = "error",
        statusText = "boom",
        activeTasks = 0,
        pendingApprovals = 0,
      ),
    )
    assertTrue(afterError.streamingDeltas.isEmpty())
  }
}
