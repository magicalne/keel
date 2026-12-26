#!/usr/bin/env python3
"""Headless Android E2E driver for Keel Chat-First redesign (16 screenshots)."""

import html
import os
import re
import subprocess
import sys
import time

ADB = os.environ.get("ADB", "adb")
OUT = os.environ.get("SCREENSHOT_DIR", "apps/android/e2e/screenshots")
PAIR_URL = os.environ["E2E_PAIR_URL"]
PKG = "dev.keel.app"

os.makedirs(OUT, exist_ok=True)


def adb(*args: str, check: bool = True) -> str:
    r = subprocess.run([ADB, *args], capture_output=True, text=True, timeout=60)
    if check and r.returncode != 0:
        raise RuntimeError(f"adb {args} failed: {r.stderr.strip()}")
    return r.stdout


def shell(cmd: str, check: bool = True) -> str:
    return adb("shell", cmd, check=check)


def center_of(xml: str, pattern: str) -> tuple[int, int] | None:
    m = re.search(pattern + r'[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml)
    if not m:
        return None
    return (int(m.group(1)) + int(m.group(3))) // 2, (int(m.group(2)) + int(m.group(4))) // 2


def summarize_xml(xml: str) -> str:
    texts = re.findall(r'text="([^"]+)"', xml)
    descs = re.findall(r'content-desc="([^"]+)"', xml)
    return f"texts={texts[:20]} descs={descs[:20]}"


def dump(dismiss_system_dialogs: bool = True) -> str:
    for _ in range(6):
        shell("rm -f /sdcard/keel-ui.xml", check=False)
        shell("uiautomator dump /sdcard/keel-ui.xml", check=False)
        out = shell("cat /sdcard/keel-ui.xml", check=False)
        if "<hierarchy" not in out:
            time.sleep(0.5)
            continue
        xml = html.unescape(out)
        if dismiss_system_dialogs and 'package="android"' in xml:
            if 'text="Wait"' in xml:
                pos = center_of(xml, r'text="Wait"')
                if pos:
                    print("[e2e] dismissed Android ANR dialog (Wait)")
                    tap(*pos)
                    time.sleep(0.6)
                    continue
            if 'text="Close app"' in xml and PKG not in xml:
                pos = center_of(xml, r'text="Close app"')
                if pos:
                    print("[e2e] dismissed non-Keel crash dialog")
                    tap(*pos)
                    time.sleep(0.6)
                    continue
        return xml
    return ""


def snap(name: str) -> None:
    path = os.path.join(OUT, name)
    r = subprocess.run([ADB, "exec-out", "screencap", "-p"], capture_output=True, timeout=30)
    if r.returncode != 0 or not r.stdout:
        raise RuntimeError(f"screencap failed for {name}")
    with open(path, "wb") as f:
        f.write(r.stdout)
    print(f"[shot] {path} ({len(r.stdout)} bytes)")


def tap(x: int, y: int) -> None:
    shell(f"input tap {x} {y}")


def must_tap_pattern(label: str, pattern: str, timeout: float = 12.0) -> None:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        last = dump()
        pos = center_of(last, pattern)
        if pos:
            tap(*pos)
            return
        time.sleep(0.5)
    try:
        snap("z-failure.png")
    except Exception:
        pass
    raise AssertionError(f"Timed out tapping {label}. {summarize_xml(last)}")


def must_tap_desc(desc: str, timeout: float = 12.0) -> None:
    must_tap_pattern(f'desc="{desc}"', rf'content-desc="{re.escape(desc)}"', timeout=timeout)


def must_tap_text(txt: str, timeout: float = 12.0) -> None:
    must_tap_pattern(f'text="{txt}"', rf'text="{re.escape(txt)}"', timeout=timeout)


def must_tap_text_contains(substr: str, timeout: float = 12.0) -> None:
    must_tap_pattern(f'text~="{substr}"', rf'text="[^"]*{re.escape(substr)}[^"]*"', timeout=timeout)


def wait_for(substr: str, timeout: float = 18.0) -> str:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        last = dump()
        if substr in last:
            return last
        time.sleep(0.5)
    try:
        snap("z-failure.png")
    except Exception:
        pass
    raise AssertionError(f"Timed out waiting for '{substr}'. {summarize_xml(last)}")


def dismiss_ime() -> None:
    out = shell("dumpsys input_method | grep mInputShown=true", check=False)
    if "mInputShown=true" in out:
        shell("input keyevent 4")
        time.sleep(0.35)


def type_text(s: str) -> None:
    safe = (
        s.replace(" ", "%s")
        .replace("&", "\\&")
        .replace("?", "\\?")
        .replace("=", "\\=")
    )
    shell(f"input text {safe}")


def main() -> None:
    phase = sys.argv[1] if len(sys.argv) > 1 else "main"
    if phase == "main":
        shell("wm dismiss-keyguard", check=False)
        shell(f"pm clear {PKG}", check=False)
        shell(f"pm grant {PKG} android.permission.RECORD_AUDIO", check=False)
        shell(f"pm grant {PKG} android.permission.POST_NOTIFICATIONS", check=False)
        shell(f"am start -W -n {PKG}/.MainActivity")

        # 01 Pairing
        wait_for("Scan pairing QR code", timeout=25.0)
        time.sleep(0.5)
        snap("01-pairing.png")

        must_tap_desc("Pair link input")
        time.sleep(0.3)
        type_text(PAIR_URL)
        time.sleep(0.3)
        if 'content-desc="Connect"' not in dump():
            dismiss_ime()
        must_tap_desc("Connect")

        # 02 Chat Home (opens straight into Meta Coordinator!)
        wait_for("Meta Coordinator", timeout=15.0)
        wait_for("Message input", timeout=10.0)
        time.sleep(0.5)
        snap("02-chat-home-empty.png")

        # Send command directly from persistent composer — no keyboard toggle!
        must_tap_desc("Message input")
        time.sleep(0.3)
        type_text("Fix auth refresh with two workers")
        time.sleep(0.3)
        must_tap_desc("Send message")
        dismiss_ime()

        # 03 Chat Home with sticky Approval banner + Live Mission strip + LinkedChatCard
        wait_for("Launched two isolated workers", timeout=15.0)
        wait_for("Approve decision", timeout=12.0)
        wait_for("Active missions", timeout=10.0)
        time.sleep(0.5)
        snap("03-chat-home-active.png")

        # 04 Mission Workspace (Workers / Board / Changes) via Live Mission strip
        must_tap_desc("Active missions")
        wait_for("Workers segment", timeout=10.0)
        time.sleep(0.4)
        snap("04-mission-workers.png")

        must_tap_desc("Board segment")
        wait_for("@worker-pi", timeout=10.0)
        time.sleep(0.4)
        snap("05-mission-board.png")

        must_tap_desc("Changes segment")
        wait_for("src/auth/refresh.ts", timeout=10.0)
        time.sleep(0.5)
        snap("06-mission-diff.png")

        # Back to Chat Home -> 07 Orca-inspired Active | Repos Drawer (zero IME hijack!)
        must_tap_desc("Back")
        wait_for("Meta Coordinator", timeout=10.0)
        must_tap_desc("Open chat and worktree tree")
        wait_for("Chats & Repos", timeout=10.0)
        wait_for("Active (", timeout=10.0)
        wait_for("feat/auth-refresh", timeout=10.0)
        time.sleep(0.5)
        ime_state = shell("dumpsys input_method | grep mInputShown=true", check=False)
        assert "mInputShown=true" not in ime_state, f"Drawer hijacked keyboard: {ime_state}"
        snap("07-chat-tree-drawer.png")

        # 07b Repos tab -> indented collapsible worktree rail (still zero IME hijack!)
        must_tap_desc("Repos workspaces tab")
        wait_for("2 worktrees", timeout=10.0)
        wait_for("feat/auth-refresh", timeout=10.0)
        time.sleep(0.4)
        ime_state = shell("dumpsys input_method | grep mInputShown=true", check=False)
        assert "mInputShown=true" not in ime_state, f"Repos tab hijacked keyboard: {ime_state}"
        snap("07b-drawer-repos.png")

        # 08 Cut into worktree chat from Repos indented rail (☰ still visible!) & steer worker
        must_tap_text_contains("feat/auth-refresh")
        wait_for("Return to Meta", timeout=10.0)
        wait_for("Open chat and worktree tree", timeout=10.0)
        wait_for("src/auth/refresh.ts", timeout=10.0)
        must_tap_desc("Message input")
        time.sleep(0.3)
        type_text("Add expiry unit test")
        time.sleep(0.3)
        must_tap_desc("Send message")
        dismiss_ime()
        wait_for("Updated agy worker", timeout=12.0)
        time.sleep(0.5)
        snap("08-worktree-chat.png")

        # 09 Standalone SessionDiffSheet via ⋮ -> Diff & Ship
        must_tap_desc("Session actions")
        wait_for("Diff & Ship", timeout=8.0)
        must_tap_text_contains("Diff & Ship")
        wait_for("src/auth/refresh.ts", timeout=10.0)
        time.sleep(0.5)
        snap("09-session-diff-sheet.png")
        must_tap_desc("Close diff")

        # 10 Sibling dropdown inside worktree chat -> switch to # main
        must_tap_desc("Switch worktree or branch")
        wait_for("# main", timeout=10.0)
        wait_for("New worktree in keel", timeout=10.0)
        time.sleep(0.4)
        snap("10-sibling-dropdown.png")
        must_tap_text("# main")
        wait_for("# main ·", timeout=10.0)

        # 11 Model & Effort sheet reachable from repo #main chat via ⋮!
        must_tap_desc("Session actions")
        wait_for("Model & Effort", timeout=8.0)
        must_tap_text("Model & Effort")
        wait_for("Model & Agent Controls", timeout=10.0)
        time.sleep(0.4)
        snap("11-model-sheet.png")
        must_tap_desc("Close")

        # 12 Return to Meta -> passive emerald return-sync pill + @repo chips
        must_tap_desc("Return to Meta")
        wait_for("Meta Coordinator", timeout=10.0)
        wait_for("Synced from", timeout=10.0)
        must_tap_desc("Message input")
        time.sleep(0.3)
        type_text("@")
        if "@api-gateway" not in dump():
            shell("input keyevent 77")
            time.sleep(0.3)
        wait_for("@api-gateway", timeout=10.0)
        time.sleep(0.4)
        snap("12-meta-returned-at-chips.png")
        # Clear draft so mic button returns
        shell("input keyevent 67")
        time.sleep(0.2)
        dismiss_ime()

        # 13 Voice Stage Overlay -> select 1 api-gateway -> closing lands straight in api-gateway chat!
        must_tap_desc("Tap to speak")
        wait_for("Live Voice", timeout=10.0)
        wait_for("1 api-gateway", timeout=10.0)
        time.sleep(0.5)
        snap("13-voice-stage.png")
        must_tap_text("1 api-gateway")
        time.sleep(0.3)
        must_tap_desc("Close voice stage")
        wait_for("api-gateway", timeout=10.0)
        must_tap_desc("Return to Meta")
        wait_for("Meta Coordinator", timeout=10.0)

        # 14 Approve decision directly from Chat Home -> open Missions & Activity hub
        must_tap_desc("Approve decision")
        time.sleep(0.6)
        must_tap_desc("Open chat and worktree tree")
        wait_for("Open missions and feed", timeout=8.0)
        must_tap_desc("Open missions and feed")
        wait_for("Missions & Activity", timeout=10.0)
        wait_for("All clear", timeout=10.0)
        time.sleep(0.4)
        snap("14-missions-hub.png")
        must_tap_desc("Activity segment")
        wait_for("Approval approved: shell_exec", timeout=10.0)
        time.sleep(0.4)
        snap("15-activity-feed.png")

        # 16 Settings (PAIRED PCS visible without scrolling!) + switch Porcelain Light
        must_tap_desc("Connection and settings")
        wait_for("PAIRED PCS (LAN)", timeout=10.0)
        wait_for("Porcelain Light", timeout=10.0)
        time.sleep(0.4)
        snap("16-settings-sheet.png")
        must_tap_desc("Porcelain Light")
        time.sleep(0.3)
        must_tap_desc("Close settings")
        must_tap_desc("Back")
        wait_for("Meta Coordinator", timeout=10.0)
        time.sleep(0.5)
        snap("17-chat-home-light.png")

        must_tap_desc("Open chat and worktree tree")
        wait_for("Chats & Repos", timeout=10.0)
        time.sleep(0.4)
        snap("18-drawer-light.png")
        must_tap_desc("Close drawer")

        print("[PASS] Android Chat-First E2E + 18 screenshots complete")

    elif phase == "offline":
        wait_for("reconnecting", timeout=20.0)
        print("[PASS] Android detected daemon offline -> reconnecting…")

    elif phase == "reconnect":
        wait_for("dev-linux", timeout=20.0)
        xml = wait_for("Launched two isolated workers", timeout=15.0)
        count = xml.count("Launched two isolated workers")
        assert count == 1, f"Duplicate or missing chat entries after reconnect: count={count}"
        print(f"[PASS] Android reconnected cleanly with count={count} (zero duplicates)")


if __name__ == "__main__":
    main()
