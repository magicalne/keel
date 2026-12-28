package dev.keel.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import dev.keel.app.data.ConnectionsStore
import dev.keel.app.data.KeelNotifier
import dev.keel.app.data.PairLinkParser
import dev.keel.app.data.SavedConnection
import dev.keel.app.protocol.ClientCommandDto
import dev.keel.app.ui.components.ChatTreeDrawer
import dev.keel.app.ui.components.ModelConfigSheet
import dev.keel.app.ui.components.SessionDiffSheet
import dev.keel.app.ui.components.SettingsSheet
import dev.keel.app.ui.components.VoiceStageOverlay
import dev.keel.app.ui.screens.MissionWorkspaceScreen
import dev.keel.app.ui.screens.MissionsHubScreen
import dev.keel.app.ui.screens.PairingScreen
import dev.keel.app.ui.screens.TalkScreen
import dev.keel.app.ui.theme.KeelTheme
import dev.keel.app.ui.theme.isDarkTheme
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    val store = ConnectionsStore(this)
    setContent {
      KeelAppRoot(store = store)
    }
  }
}

private fun mergeDictatedDraft(existing: String, transcript: String): String {
  val addition = transcript.trim()
  if (addition.isEmpty()) return existing
  return if (existing.isBlank()) {
    addition
  } else if (existing.last().isWhitespace()) {
    existing + addition
  } else {
    "$existing $addition"
  }
}

private enum class AppRoute {
  HOME,
  MISSIONS,
  MISSION,
  PAIRING,
}

@Composable
private fun KeelAppRoot(store: ConnectionsStore) {
  val context = LocalContext.current
  var themeId by remember { mutableStateOf(store.loadThemeId()) }
  var connections by remember { mutableStateOf(store.loadConnections()) }
  var activeId by remember { mutableStateOf(store.activeConnectionId() ?: connections.firstOrNull()?.id) }
  val activeConn = connections.firstOrNull { it.id == activeId }

  var route by remember { mutableStateOf(if (activeConn == null) AppRoute.PAIRING else AppRoute.HOME) }
  var selectedRootTaskId by remember { mutableStateOf<String?>(null) }
  var missionInitialSegment by remember { mutableStateOf("workers") }
  var missionReturnRoute by remember { mutableStateOf(AppRoute.HOME) }
  var showSettings by remember { mutableStateOf(false) }
  var showModelSheet by remember { mutableStateOf(false) }
  var showDiffSheet by remember { mutableStateOf(false) }

  val app = remember { context.applicationContext as KeelApplication }
  val client = app.client
  val state by client.state.collectAsState()
  val voiceController = app.voiceController
  val voiceState by voiceController.ui.collectAsState()
  val dictationController = app.dictationController
  val dictationState by dictationController.ui.collectAsState()
  var voiceStageOpen by remember { mutableStateOf(voiceController.ui.value.active) }
  var pendingMicAction by remember { mutableStateOf<String?>(null) }
  var pairError by remember { mutableStateOf<String?>(null) }
  var draft by remember { mutableStateOf("") }
  var chatBackStack by remember { mutableStateOf(listOf("meta")) }
  val drawerState = rememberDrawerState(DrawerValue.Closed)
  val snackbarHostState = remember { SnackbarHostState() }
  val scope = rememberCoroutineScope()

  LaunchedEffect(state.lastNotice) {
    val msg = state.lastNotice ?: return@LaunchedEffect
    snackbarHostState.showSnackbar(msg)
    client.clearNotice()
  }

  val openChatSession: (String, Boolean) -> Unit = { sid, resetToMeta ->
    chatBackStack = when {
      resetToMeta || sid == "meta" -> listOf("meta")
      chatBackStack.lastOrNull() == sid -> chatBackStack
      else -> chatBackStack.filterNot { it == sid } + sid
    }
    client.send(ClientCommandDto.SessionSelect(sessionId = sid))
    route = AppRoute.HOME
  }

  val popChatBack: () -> Unit = {
    if (chatBackStack.size > 1) {
      val nextStack = chatBackStack.dropLast(1)
      chatBackStack = nextStack
      client.send(ClientCommandDto.SessionSelect(sessionId = nextStack.last()))
    } else if (state.activeSessionId != "meta") {
      chatBackStack = listOf("meta")
      client.send(ClientCommandDto.SessionSelect(sessionId = "meta"))
    }
  }

  LaunchedEffect(state.activeSessionId) {
    val sid = state.activeSessionId
    if (sid == "meta") {
      if (chatBackStack.lastOrNull() != "meta") chatBackStack = listOf("meta")
    } else if (chatBackStack.lastOrNull() != sid) {
      chatBackStack = chatBackStack.filterNot { it == sid } + sid
    }
  }

  BackHandler(
    enabled = !voiceStageOpen && (
      route == AppRoute.MISSIONS ||
        route == AppRoute.MISSION ||
        drawerState.isOpen ||
        (route == AppRoute.HOME && state.activeSessionId != "meta")
      ),
  ) {
    when {
      drawerState.isOpen -> scope.launch { drawerState.close() }
      route == AppRoute.MISSION -> route = missionReturnRoute
      route == AppRoute.MISSIONS -> route = AppRoute.HOME
      else -> popChatBack()
    }
  }

  LaunchedEffect(voiceState.active) {
    if (voiceState.active) voiceStageOpen = true
  }

  val connectTo: (SavedConnection) -> Unit = { conn ->
    val next = connections.filterNot { it.id == conn.id } + conn
    connections = next
    activeId = conn.id
    store.saveConnections(next)
    store.setActiveConnectionId(conn.id)
    pairError = null
    showSettings = false
    route = AppRoute.HOME
    client.connect(conn)
  }

  val openMission: (String, String?, AppRoute) -> Unit = { rootId, focusTaskId, from ->
    selectedRootTaskId = rootId
    missionInitialSegment = "workers"
    missionReturnRoute = from
    val inspectId = focusTaskId ?: state.tasks.values.firstOrNull { it.parentTaskId == rootId }?.id ?: rootId
    client.send(ClientCommandDto.TaskInspect(taskId = inspectId, lod = 2))
    client.send(ClientCommandDto.WorktreeDiff(taskId = inspectId))
    route = AppRoute.MISSION
  }

  val openStandaloneDiff: () -> Unit = {
    client.send(ClientCommandDto.WorktreeDiff(sessionId = state.activeSessionId))
    showDiffSheet = true
  }

  val pendingCount = state.pendingApprovals.size
  LaunchedEffect(pendingCount) {
    val top = state.pendingApprovals.firstOrNull()
    if (top != null) {
      KeelNotifier.notify(context, top.id.hashCode(), "Approval needed · ${top.toolName}", top.actionSummary)
    }
  }

  val qrLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
    val contents = result.contents ?: return@rememberLauncherForActivityResult
    val parsed = PairLinkParser.parse(contents)
    if (parsed != null) connectTo(parsed) else pairError = "Invalid Keel QR code"
  }

  val notifPermissionLauncher = rememberLauncherForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { }

  val startVoiceSession: () -> Unit = {
    if (activeConn != null) {
      dictationController.cancel()
      if (state.activeSessionId != "meta") {
        openChatSession("meta", true)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val hasNotif = ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
        if (!hasNotif) {
          notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
      }
      voiceStageOpen = true
      voiceController.start(activeConn, mode = "vad")
    }
  }

  val micPermissionLauncher = rememberLauncherForActivityResult(
    ActivityResultContracts.RequestPermission(),
  ) { granted ->
    val pending = pendingMicAction
    pendingMicAction = null
    if (granted) {
      if (pending == "dictate") {
        scope.launch { snackbarHostState.showSnackbar("Mic ready — hold to dictate") }
      } else {
        startVoiceSession()
      }
    }
  }

  val triggerVoice: () -> Unit = {
    if (activeConn != null) {
      val hasMic = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO,
      ) == PackageManager.PERMISSION_GRANTED
      if (hasMic) {
        startVoiceSession()
      } else {
        pendingMicAction = "live"
        micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
      }
    }
  }

  val startDictation: () -> Unit = {
    val conn = activeConn
    if (conn != null) {
      val hasMic = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.RECORD_AUDIO,
      ) == PackageManager.PERMISSION_GRANTED
      if (!hasMic) {
        pendingMicAction = "dictate"
        micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
      } else {
        dictationController.start(
          connection = conn,
          onBeforeStart = {
            if (voiceController.ui.value.active) {
              voiceController.stop()
              voiceStageOpen = false
            }
          },
          onTranscript = { text ->
            draft = mergeDictatedDraft(draft, text)
          },
          onShortTap = {
            scope.launch { snackbarHostState.showSnackbar("Hold to dictate") }
          },
          onError = { err ->
            scope.launch { snackbarHostState.showSnackbar(err) }
          },
        )
      }
    }
  }

  val submitComposer: () -> Unit = {
    val msg = draft.trim()
    if (msg.isNotEmpty()) {
      draft = ""
      when (msg) {
        "/model" -> showModelSheet = true
        "/diff", "/review" -> openStandaloneDiff()
        "/missions", "/activity", "/feed" -> route = AppRoute.MISSIONS
        "/meta" -> openChatSession("meta", true)
        "/new" -> client.send(ClientCommandDto.SessionReset(sessionId = state.activeSessionId))
        "/compact" -> client.send(ClientCommandDto.SessionCompact(sessionId = state.activeSessionId))
        else -> client.send(
          ClientCommandDto.Chat(
            text = msg,
            source = "text",
            sessionId = state.activeSessionId,
          ),
        )
      }
    }
  }

  LaunchedEffect(activeConn?.id) {
    if (activeConn != null) client.connect(activeConn)
  }

  val lifecycleOwner = LocalLifecycleOwner.current
  DisposableEffect(lifecycleOwner) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        client.onAppForegrounded()
        voiceController.reconnectNowIfNeeded()
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
    }
  }

  val systemDark = isSystemInDarkTheme()
  val isDark = isDarkTheme(themeId, systemDark)
  val view = LocalView.current
  SideEffect {
    val window = (view.context as? ComponentActivity)?.window ?: return@SideEffect
    val insetsController = WindowCompat.getInsetsController(window, view)
    insetsController.isAppearanceLightStatusBars = !isDark
    insetsController.isAppearanceLightNavigationBars = !isDark
  }

  KeelTheme(themeId = themeId) {
    val cs = MaterialTheme.colorScheme
    val effects = MaterialTheme.motionScheme.fastEffectsSpec<Float>()
    val spatial = MaterialTheme.motionScheme.fastSpatialSpec<Float>()

    Box(
      modifier = Modifier
        .fillMaxSize()
        .background(cs.background),
    ) {
      AnimatedContent(
        targetState = route,
        transitionSpec = {
          (fadeIn(effects) + scaleIn(initialScale = 0.97f, animationSpec = spatial)) togetherWith
            fadeOut(effects)
        },
        modifier = Modifier.fillMaxSize(),
        label = "rootRoute",
      ) { currentRoute ->
        when (currentRoute) {
          AppRoute.PAIRING -> Box(
            modifier = Modifier
              .fillMaxSize()
              .statusBarsPadding()
              .navigationBarsPadding(),
          ) {
            PairingScreen(
              errorMessage = pairError,
              onPastePairLink = { raw ->
                val parsed = PairLinkParser.parse(raw)
                if (parsed != null) connectTo(parsed) else pairError = "Expected http://<ip>:<port>/?pair=<token>"
              },
              onScanQr = {
                qrLauncher.launch(ScanOptions().setPrompt("Scan Keel LAN pairing QR"))
              },
            )
          }

          AppRoute.MISSIONS -> Box(
            modifier = Modifier
              .fillMaxSize()
              .statusBarsPadding(),
          ) {
            MissionsHubScreen(
              state = state,
              onBack = { route = AppRoute.HOME },
              onOpenSettings = { showSettings = true },
              onApprove = { id ->
                client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "approved"))
              },
              onDeny = { id ->
                client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "denied"))
              },
              onInspectMission = { rootId, focusId ->
                openMission(rootId, focusId, AppRoute.MISSIONS)
              },
            )
          }

          AppRoute.MISSION -> {
            val rootId = selectedRootTaskId
            val rootTask = rootId?.let { state.tasks[it] } ?: state.tasks.values.firstOrNull { it.rootTaskId == rootId }
            if (rootTask == null) {
              LaunchedEffect(Unit) { route = AppRoute.HOME }
            } else {
              val workers = state.tasks.values.filter { it.rootTaskId == rootTask.rootTaskId && it.id != rootTask.id }
                .sortedBy { it.createdAt }
              val board = state.boardEntries.filter { it.rootTaskId == rootTask.rootTaskId }
              val proj = state.inspectedTask?.takeIf { it.task.rootTaskId == rootTask.rootTaskId }
              Box(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
                MissionWorkspaceScreen(
                  rootTask = rootTask,
                  workers = workers,
                  boardEntries = board,
                  projection = proj,
                  diffResult = state.activeDiff,
                  lastShipResult = state.lastShipResult,
                  initialSegment = missionInitialSegment,
                  onBack = { route = missionReturnRoute },
                  onSendMessage = { rId, toId, text ->
                    client.send(ClientCommandDto.AgentMessage(rootTaskId = rId, toId = toId, text = text))
                  },
                  onOpenChat = { tid ->
                    val match = state.sessions.firstOrNull { it.taskId == tid }
                    if (match != null) {
                      openChatSession(match.id, false)
                    }
                  },
                  onInterruptTask = { tid ->
                    val match = state.sessions.firstOrNull { it.taskId == tid }
                    client.send(ClientCommandDto.Abort(taskId = tid, sessionId = match?.id))
                  },
                  onCancelTask = { tid ->
                    client.send(ClientCommandDto.TaskCancel(taskId = tid, reason = "cancelled from Android"))
                  },
                  onInspectChanges = { tid ->
                    client.send(ClientCommandDto.TaskInspect(taskId = tid, lod = 2))
                    client.send(ClientCommandDto.WorktreeDiff(taskId = tid))
                  },
                  onSendFeedback = { filePath, comment ->
                    client.send(
                      ClientCommandDto.WorktreeFeedback(
                        sessionId = state.activeSessionId,
                        taskId = workers.firstOrNull()?.id ?: rootTask.id,
                        filePath = filePath,
                        comment = comment,
                      ),
                    )
                  },
                  onShip = { action, msg ->
                    client.send(
                      ClientCommandDto.WorktreeShip(
                        action = action,
                        sessionId = state.activeSessionId,
                        taskId = workers.firstOrNull()?.id ?: rootTask.id,
                        message = msg,
                        title = msg,
                      ),
                    )
                  },
                  onArchiveWorktree = {
                    val match = state.sessions.firstOrNull { it.taskId == rootTask.id || it.id == state.activeSessionId }
                    if (match != null && match.id != "meta") {
                      client.send(ClientCommandDto.SessionClose(sessionId = match.id, removeWorktree = true))
                    }
                    route = AppRoute.HOME
                  },
                )
              }
            }
          }

          AppRoute.HOME -> ModalNavigationDrawer(
            drawerState = drawerState,
            gesturesEnabled = route == AppRoute.HOME && !voiceStageOpen,
            drawerContent = {
              ChatTreeDrawer(
                state = state,
                isOpen = drawerState.isOpen,
                onSelectSession = { sid -> openChatSession(sid, sid == "meta") },
                onOpenRepoMain = { repo ->
                  client.send(ClientCommandDto.RepoOpen(idOrPath = repo.id))
                  openChatSession("bot-${repo.id}", false)
                },
                onCreateWorktree = { repoId, branchName ->
                  client.send(
                    ClientCommandDto.SessionCreate(
                      agentKind = state.defaultAgent,
                      repoIdOrPath = repoId,
                      title = branchName,
                      useWorktree = true,
                      worktreeName = branchName,
                    ),
                  )
                },
                onCloseWorktree = { sid ->
                  client.send(ClientCommandDto.SessionClose(sessionId = sid, removeWorktree = true))
                  if (state.activeSessionId == sid) openChatSession("meta", true)
                },
                onDismissSession = { sid ->
                  client.send(ClientCommandDto.SessionClose(sessionId = sid, removeWorktree = false))
                  if (state.activeSessionId == sid) openChatSession("meta", true)
                },
                onOpenMissions = { route = AppRoute.MISSIONS },
                onOpenSettings = { showSettings = true },
                onClose = { scope.launch { drawerState.close() } },
              )
            },
          ) {
            Box(
              modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding(),
            ) {
              TalkScreen(
                state = state,
                draft = draft,
                onDraftChange = { draft = it },
                onSendText = submitComposer,
                onStartVoice = triggerVoice,
                onAbort = { client.send(ClientCommandDto.Abort(sessionId = state.activeSessionId)) },
                dictation = dictationState,
                onDictationStart = startDictation,
                onDictationCancelChange = { dictationController.setCancelling(it) },
                onDictationEnd = { dictationController.finish() },
                onDictationCancel = { dictationController.cancel() },
                onOpenMission = { rootId -> openMission(rootId, null, AppRoute.HOME) },
                onOpenMissionsHub = { route = AppRoute.MISSIONS },
                onApprove = { id ->
                  client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "approved"))
                },
                onDeny = { id ->
                  client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "denied"))
                },
                onOpenDrawer = { scope.launch { drawerState.open() } },
                onSelectSession = { sid -> openChatSession(sid, sid == "meta") },
                onGoMeta = { openChatSession("meta", true) },
                onCreateWorktree = { repoId, branchName ->
                  client.send(
                    ClientCommandDto.SessionCreate(
                      agentKind = state.defaultAgent,
                      repoIdOrPath = repoId,
                      title = branchName,
                      useWorktree = true,
                      worktreeName = branchName,
                    ),
                  )
                },
                onArchiveSession = { sid ->
                  client.send(ClientCommandDto.SessionClose(sessionId = sid, removeWorktree = true))
                  openChatSession("meta", true)
                },
                onOpenSettings = { showSettings = true },
                onOpenModelConfig = { showModelSheet = true },
                onOpenDiff = openStandaloneDiff,
                onCompactSession = { client.send(ClientCommandDto.SessionCompact(sessionId = state.activeSessionId)) },
                onNewSession = { client.send(ClientCommandDto.SessionReset(sessionId = state.activeSessionId)) },
              )
            }
          }
        }
      }

      // Global SnackbarHost so daemon errors & notices are never silently swallowed
      SnackbarHost(
        hostState = snackbarHostState,
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .navigationBarsPadding()
          .padding(start = 16.dp, end = 16.dp, bottom = 74.dp),
      ) { data ->
        Snackbar(
          snackbarData = data,
          shape = RoundedCornerShape(14.dp),
          containerColor = cs.surfaceContainerHighest,
          contentColor = cs.onSurface,
        )
      }

      AnimatedVisibility(
        visible = voiceStageOpen,
        enter = fadeIn(effects) + scaleIn(initialScale = 0.94f, animationSpec = spatial),
        exit = fadeOut(effects) + scaleOut(targetScale = 0.96f, animationSpec = spatial),
      ) {
        val topApr = state.pendingApprovals.firstOrNull()
        VoiceStageOverlay(
          voice = voiceState,
          ttsMuted = state.ttsMuted,
          lastAssistantReply = state.chat.lastOrNull { it.role == "assistant" }?.text,
          pendingApprovalSummary = topApr?.actionSummary,
          onApproveQuick = {
            if (topApr != null) {
              client.send(ClientCommandDto.ApprovalDecide(approvalId = topApr.id, decision = "approved"))
            }
          },
          onToggleMute = {
            client.send(ClientCommandDto.VoiceConfig(muted = !state.ttsMuted))
          },
          onInterrupt = { voiceController.interrupt() },
          onCommit = { voiceController.commitUtterance() },
          onReconnect = {
            client.reconnectNowIfNeeded()
            voiceController.reconnectNowIfNeeded()
          },
          onClose = {
            voiceController.stop()
            voiceStageOpen = false
            route = AppRoute.HOME
          },
        )
      }

      if (showDiffSheet) {
        val sess = state.activeSession
        val title = when {
          !sess?.worktreeBranch.isNullOrBlank() -> sess!!.worktreeBranch!!
          !sess?.repoName.isNullOrBlank() -> "${sess!!.repoName} #main"
          else -> state.activeRepo?.name ?: "Session"
        }
        SessionDiffSheet(
          sessionId = state.activeSessionId,
          title = title,
          isWorktree = !sess?.worktreePath.isNullOrBlank(),
          diffResult = state.activeDiff,
          lastShipResult = state.lastShipResult,
          onSendFeedback = { filePath, comment ->
            client.send(
              ClientCommandDto.WorktreeFeedback(
                sessionId = state.activeSessionId,
                taskId = sess?.taskId,
                filePath = filePath,
                comment = comment,
              ),
            )
          },
          onShip = { action, msg ->
            client.send(
              ClientCommandDto.WorktreeShip(
                action = action,
                sessionId = state.activeSessionId,
                taskId = sess?.taskId,
                message = msg,
                title = msg,
              ),
            )
          },
          onArchiveWorktree = {
            if (sess != null && sess.id != "meta") {
              client.send(ClientCommandDto.SessionClose(sessionId = sess.id, removeWorktree = true))
              openChatSession("meta", true)
            }
          },
          onDismiss = { showDiffSheet = false },
        )
      }

      if (showModelSheet) {
        val sess = state.activeSession
        ModelConfigSheet(
          activeProvider = sess?.provider,
          activeAgentKind = sess?.agentKind ?: "pi-durable",
          activeModelId = sess?.modelId ?: state.defaultModel,
          activeEffort = sess?.thinkingLevel ?: state.defaultThinkingLevel,
          activeMode = sess?.mode ?: state.defaultMode,
          defaultAgent = state.defaultAgent,
          models = state.models,
          agents = state.agents,
          onSelectModel = { provider, modelId ->
            client.send(
              ClientCommandDto.ModelSet(
                provider = provider,
                modelId = modelId,
                sessionId = state.activeSessionId,
              ),
            )
          },
          onSelectEffort = { effort ->
            client.send(
              ClientCommandDto.ModelSet(
                provider = sess?.provider ?: "",
                modelId = sess?.modelId ?: "",
                thinkingLevel = effort,
                sessionId = state.activeSessionId,
              ),
            )
          },
          onSelectMode = { mode ->
            client.send(
              ClientCommandDto.ModelSet(
                provider = sess?.provider ?: "",
                modelId = sess?.modelId ?: "",
                mode = mode,
                sessionId = state.activeSessionId,
              ),
            )
          },
          onSelectDefaultAgent = { kind ->
            client.send(ClientCommandDto.AgentSetDefault(agentKind = kind))
          },
          onNewSession = {
            client.send(ClientCommandDto.SessionReset(sessionId = state.activeSessionId))
          },
          onCompactSession = {
            client.send(ClientCommandDto.SessionCompact(sessionId = state.activeSessionId))
          },
          onDismiss = { showModelSheet = false },
        )
      }

      if (showSettings) {
        SettingsSheet(
          selectedThemeId = themeId,
          voiceReady = state.voiceReady,
          workspaceDir = state.workspaceDir,
          repos = state.repos,
          connections = connections,
          activeId = activeId,
          onSelectTheme = { id ->
            themeId = id
            store.saveThemeId(id)
          },
          onOpenRepo = { idOrPath ->
            client.send(ClientCommandDto.RepoOpen(idOrPath = idOrPath))
          },
          onImportRepo = { path ->
            client.send(ClientCommandDto.RepoImport(path = path, activate = true))
          },
          onRemoveRepo = { id ->
            client.send(ClientCommandDto.RepoRemove(id = id))
          },
          onCompletePath = { prefix -> client.completePaths(prefix) },
          onSelectConnection = { connectTo(it) },
          onUnpairConnection = { removed ->
            val next = connections.filterNot { it.id == removed.id }
            connections = next
            store.saveConnections(next)
            if (activeId == removed.id) {
              activeId = next.firstOrNull()?.id
              store.setActiveConnectionId(activeId)
              if (activeId == null) {
                client.disconnect()
                showSettings = false
                route = AppRoute.PAIRING
              }
            }
          },
          onAddConnection = {
            showSettings = false
            route = AppRoute.PAIRING
          },
          onDismiss = { showSettings = false },
        )
      }
    }
  }
}
