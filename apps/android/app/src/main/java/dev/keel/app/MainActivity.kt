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
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalNavigationDrawer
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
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
import dev.keel.app.data.KeelClient
import dev.keel.app.data.KeelNotifier
import dev.keel.app.data.PairLinkParser
import dev.keel.app.data.SavedConnection
import dev.keel.app.protocol.ClientCommandDto
import dev.keel.app.ui.components.ChatTreeDrawer
import dev.keel.app.ui.components.KeelFloatingDock
import dev.keel.app.ui.components.KeelTab
import dev.keel.app.ui.components.KeelTopBar
import dev.keel.app.ui.components.ModelConfigSheet
import dev.keel.app.ui.components.SettingsSheet
import dev.keel.app.ui.components.VoiceStageOverlay
import dev.keel.app.ui.components.WorkspaceSessionSheet
import dev.keel.app.ui.screens.FeedScreen
import dev.keel.app.ui.screens.MissionWorkspaceScreen
import dev.keel.app.ui.screens.NowScreen
import dev.keel.app.ui.screens.PairingScreen
import dev.keel.app.ui.screens.TalkScreen
import dev.keel.app.ui.theme.KeelTheme
import dev.keel.app.ui.theme.isDarkTheme
import dev.keel.app.voice.VoiceController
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

private enum class AppRoute {
  HOME,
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
  var activeTab by remember { mutableStateOf(KeelTab.NOW) }
  var selectedRootTaskId by remember { mutableStateOf<String?>(null) }
  var missionInitialSegment by remember { mutableStateOf("workers") }
  var showSettings by remember { mutableStateOf(false) }
  var showWorkspaceSheet by remember { mutableStateOf(false) }
  var showModelSheet by remember { mutableStateOf(false) }
  var textMode by remember { mutableStateOf(false) }
  val app = remember { context.applicationContext as KeelApplication }
  val client = app.client
  val state by client.state.collectAsState()
  val voiceController = app.voiceController
  val voiceState by voiceController.ui.collectAsState()
  var voiceStageOpen by remember { mutableStateOf(voiceController.ui.value.active) }
  var pairError by remember { mutableStateOf<String?>(null) }
  var draft by remember { mutableStateOf("") }
  var chatBackStack by remember { mutableStateOf(listOf("meta")) }
  val drawerState = rememberDrawerState(DrawerValue.Closed)
  val scope = rememberCoroutineScope()

  val openChatSession: (String, Boolean) -> Unit = { sid, resetToMeta ->
    chatBackStack = when {
      resetToMeta || sid == "meta" -> listOf("meta")
      chatBackStack.lastOrNull() == sid -> chatBackStack
      else -> chatBackStack + sid
    }
    client.send(ClientCommandDto.SessionSelect(sessionId = sid))
    activeTab = KeelTab.TALK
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
      chatBackStack = chatBackStack + sid
    }
  }

  BackHandler(
    enabled = route == AppRoute.HOME &&
      !voiceStageOpen &&
      (drawerState.isOpen || (activeTab == KeelTab.TALK && state.activeSessionId != "meta")),
  ) {
    if (drawerState.isOpen) {
      scope.launch { drawerState.close() }
    } else {
      popChatBack()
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

  val openMission: (String, String?) -> Unit = { rootId, focusTaskId ->
    selectedRootTaskId = rootId
    missionInitialSegment = "workers"
    val inspectId = focusTaskId ?: state.tasks.values.firstOrNull { it.parentTaskId == rootId }?.id ?: rootId
    client.send(ClientCommandDto.TaskInspect(taskId = inspectId, lod = 2))
    client.send(ClientCommandDto.WorktreeDiff(taskId = inspectId))
    route = AppRoute.MISSION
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
    if (granted) startVoiceSession()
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
                  onBack = { route = AppRoute.HOME },
                  onSendMessage = { rId, toId, text ->
                    client.send(ClientCommandDto.AgentMessage(rootTaskId = rId, toId = toId, text = text))
                  },
                  onOpenChat = { tid ->
                    val match = state.sessions.firstOrNull { it.taskId == tid }
                    if (match != null) {
                      client.send(ClientCommandDto.SessionSelect(sessionId = match.id))
                      activeTab = KeelTab.TALK
                      route = AppRoute.HOME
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
            gesturesEnabled = route == AppRoute.HOME && activeTab == KeelTab.TALK && !voiceStageOpen,
            drawerContent = {
              ChatTreeDrawer(
                state = state,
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
                  activeTab = KeelTab.TALK
                },
                onOpenWorkspaceSheet = { showWorkspaceSheet = true },
                onClose = { scope.launch { drawerState.close() } },
              )
            },
          ) {
            Box(modifier = Modifier.fillMaxSize()) {
            Column(
              modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding(),
            ) {
              if (activeTab != KeelTab.TALK) {
                KeelTopBar(
                  title = when (activeTab) {
                    KeelTab.NOW -> "Keel"
                    KeelTab.TALK -> "Talk"
                    KeelTab.FEED -> "Feed"
                  },
                  subtitle = state.activeRepo?.let { r ->
                    if (r.branch != null) "${r.name} · ${r.branch}" else r.name
                  } ?: state.activeSession?.title,
                  machineName = state.machine,
                  linkStatus = state.linkStatus,
                  onOpenSettings = { showSettings = true },
                  onOpenWorkspace = { showWorkspaceSheet = true },
                )
              }

              AnimatedContent(
                targetState = activeTab,
                transitionSpec = { fadeIn(effects) togetherWith fadeOut(effects) },
                modifier = Modifier.weight(1f).fillMaxSize(),
                label = "homeTab",
              ) { tab ->
                when (tab) {
                  KeelTab.NOW -> NowScreen(
                    state = state,
                    onApprove = { id ->
                      client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "approved"))
                    },
                    onDeny = { id ->
                      client.send(ClientCommandDto.ApprovalDecide(approvalId = id, decision = "denied"))
                    },
                    onInspectMission = { rootId, focusId -> openMission(rootId, focusId) },
                  )

                  KeelTab.TALK -> TalkScreen(
                    state = state,
                    onOpenMission = { rootId -> openMission(rootId, null) },
                    onOpenDrawer = { scope.launch { drawerState.open() } },
                    onSelectSession = { sid -> openChatSession(sid, sid == "meta") },
                    onGoMeta = { openChatSession("meta", true) },
                    onNavigateBack = { popChatBack() },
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
                    onOpenSettings = { showSettings = true },
                    onOpenModelConfig = { showModelSheet = true },
                    onOpenReview = {
                      val rootId = state.tasks.values.firstOrNull { it.id == state.activeSession?.taskId }?.rootTaskId
                        ?: state.tasks.values.firstOrNull()?.rootTaskId
                      client.send(ClientCommandDto.WorktreeDiff(sessionId = state.activeSessionId))
                      if (rootId != null) {
                        selectedRootTaskId = rootId
                        missionInitialSegment = "changes"
                        route = AppRoute.MISSION
                      } else {
                        showWorkspaceSheet = true
                      }
                    },
                  )

                  KeelTab.FEED -> FeedScreen(
                    events = state.feedEvents,
                    onOpenTask = { tid ->
                      val rootId = state.tasks[tid]?.rootTaskId ?: tid
                      openMission(rootId, tid)
                    },
                  )
                }
              }
            }

            // Soft vertical scrim so scrolled cards melt smoothly behind the floating dock
            Box(
              modifier = Modifier
                .align(Alignment.BottomCenter)
                .fillMaxWidth()
                .height(118.dp)
                .background(
                  Brush.verticalGradient(
                    colors = listOf(
                      Color.Transparent,
                      cs.background.copy(alpha = 0.78f),
                      cs.background,
                    ),
                  ),
                ),
            )

            KeelFloatingDock(
              activeTab = activeTab,
              pendingDecisions = state.pendingApprovals.size,
              textMode = textMode,
              draft = draft,
              repos = state.repos,
              onSelectTab = { activeTab = it },
              onToggleTextMode = { textMode = it },
              onDraftChange = { draft = it },
              onSendText = {
                val msg = draft.trim()
                if (msg.isNotEmpty()) {
                  draft = ""
                  textMode = false
                  when {
                    msg == "/switch" || msg == "/repo" -> showWorkspaceSheet = true
                    msg == "/model" -> showModelSheet = true
                    msg == "/new" -> client.send(ClientCommandDto.SessionReset(sessionId = state.activeSessionId))
                    msg == "/compact" -> client.send(ClientCommandDto.SessionCompact(sessionId = state.activeSessionId))
                    msg == "/review" -> {
                      client.send(ClientCommandDto.WorktreeDiff(sessionId = state.activeSessionId))
                      val rootId = state.tasks.values.firstOrNull()?.rootTaskId
                      if (rootId != null) {
                        selectedRootTaskId = rootId
                        missionInitialSegment = "changes"
                        route = AppRoute.MISSION
                      }
                    }
                    else -> client.send(
                      ClientCommandDto.Chat(
                        text = msg,
                        source = "text",
                        sessionId = state.activeSessionId,
                      ),
                    )
                  }
                }
              },
              onStartVoice = {
                if (activeConn != null) {
                  val hasMic = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.RECORD_AUDIO,
                  ) == PackageManager.PERMISSION_GRANTED
                  if (hasMic) {
                    startVoiceSession()
                  } else {
                    micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                  }
                }
              },
              modifier = Modifier
                .align(Alignment.BottomCenter)
                .imePadding()
                .navigationBarsPadding()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            )
            }
          }
        }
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
          repos = state.repos,
          voiceTarget = state.voiceTarget,
          onSelectVoiceTarget = { target ->
            client.send(ClientCommandDto.VoiceTargetSet(target = target))
          },
          onApproveQuick = {
            if (topApr != null) {
              client.send(ClientCommandDto.ApprovalDecide(approvalId = topApr.id, decision = "approved"))
            }
          },
          onToggleMode = { nextMode ->
            if (activeConn != null) voiceController.setMode(activeConn, nextMode)
          },
          onToggleMute = {
            client.send(ClientCommandDto.VoiceConfig(muted = !state.ttsMuted))
          },
          onPttStart = { voiceController.pttStart() },
          onPttEnd = { voiceController.pttEnd() },
          onInterrupt = { voiceController.interrupt() },
          onReconnect = {
            client.reconnectNowIfNeeded()
            voiceController.reconnectNowIfNeeded()
          },
          onClose = {
            voiceController.stop()
            voiceStageOpen = false
          },
        )
      }

      if (showWorkspaceSheet) {
        WorkspaceSessionSheet(
          workspaceDir = state.workspaceDir,
          activeSessionId = state.activeSessionId,
          sessions = state.sessions,
          repos = state.repos,
          agents = state.agents,
          defaultAgent = state.defaultAgent,
          onSelectSession = { sid ->
            client.send(ClientCommandDto.SessionSelect(sessionId = sid))
            activeTab = KeelTab.TALK
          },
          onCloseSession = { sid, rmWt ->
            client.send(ClientCommandDto.SessionClose(sessionId = sid, removeWorktree = rmWt))
          },
          onCreateSession = { agentKind, repoIdOrPath, useWorktree, wtName, prompt ->
            client.send(
              ClientCommandDto.SessionCreate(
                agentKind = agentKind,
                repoIdOrPath = repoIdOrPath,
                useWorktree = useWorktree,
                worktreeName = wtName,
                prompt = prompt,
              ),
            )
            activeTab = KeelTab.TALK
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
          onDismiss = { showWorkspaceSheet = false },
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
