#!/usr/bin/env python3
"""Headless Android E2E driver + 18-screenshot end-to-end verification for Keel."""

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
    logged_err = False
    for _ in range(6):
        shell("rm -f /sdcard/keel-ui.xml", check=False)
        res = shell("uiautomator dump /sdcard/keel-ui.xml", check=False)
        out = shell("cat /sdcard/keel-ui.xml", check=False)
        if "<hierarchy" not in out:
            if not logged_err and res.strip():
                print(f"[e2e] uiautomator dump retry: {res.strip()[:140]}")
                logged_err = True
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
                    print("[e2e] dismissed non-Keel Android crash dialog (Close app)")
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


def tap_desc(desc: str, timeout: float = 12.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        pos = center_of(dump(), rf'content-desc="{re.escape(desc)}"')
        if pos:
            tap(*pos)
            return True
        time.sleep(0.5)
    return False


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
    raise AssertionError(
        f"Timed out waiting for '{substr}' in UI hierarchy. {summarize_xml(last)}"
    )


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


def ensure_in_meta() -> None:
    xml = dump()
    if 'content-desc="Return to Meta"' in xml:
        pos = center_of(xml, r'content-desc="Return to Meta"')
        if pos:
            tap(*pos)
            wait_for("Meta Coordinator", timeout=10.0)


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
        time.sleep(0.6)
        snap("01-pairing.png")

        must_tap_desc("Pair link input")
        time.sleep(0.4)
        type_text(PAIR_URL)
        time.sleep(0.4)
        if 'content-desc="Connect"' not in dump():
            dismiss_ime()
        must_tap_desc("Connect")

        # 02 Now ready
        wait_for("Quiet bridge", timeout=15.0)
        time.sleep(0.5)
        snap("02-now-ready.png")

        # Send command via keyboard toggle
        must_tap_desc("Type command")
        must_tap_desc("Command input")
        time.sleep(0.3)
        type_text("Fix auth refresh with two workers")
        time.sleep(0.3)
        must_tap_desc("Send command")

        # 03 Now triage (Needs Decision + Grouped Active Mission card)
        wait_for("NEEDS YOUR DECISION", timeout=15.0)
        wait_for("Implement token refresh", timeout=10.0)
        time.sleep(0.5)
        snap("03-now-triage.png")

        # 04 Mission Workspace -> Workers
        must_tap_text("Refactor auth refresh flow")
        wait_for("Workers segment", timeout=10.0)
        time.sleep(0.5)
        snap("04-mission-workers.png")

        # 05 Mission Workspace -> Board
        must_tap_desc("Board segment")
        wait_for("@worker-pi", timeout=10.0)
        time.sleep(0.5)
        snap("05-mission-board.png")

        # 06 Mission Workspace -> Changes (real unified diff)
        must_tap_desc("Changes segment")
        wait_for("src/auth/refresh.ts", timeout=10.0)
        time.sleep(0.6)
        snap("06-mission-diff.png")

        # 07 Back to Now -> Talk tab (Meta Coordinator + LinkedChatCard)
        must_tap_desc("Back")
        wait_for("NEEDS YOUR DECISION", timeout=10.0)
        must_tap_desc("Talk tab")
        wait_for("Meta Coordinator", timeout=10.0)
        wait_for("Launched two isolated workers", timeout=10.0)
        time.sleep(0.6)
        snap("07-talk-meta.png")

        # 08 Open Orca 3-level ChatTreeDrawer
        must_tap_desc("Open chat and worktree tree")
        wait_for("Chats & Worktrees", timeout=10.0)
        wait_for("feat/auth-refresh", timeout=10.0)
        time.sleep(0.5)
        snap("08-chat-tree-drawer.png")

        # 09 Cut into worktree chat from drawer & steer worker
        must_tap_text_contains("feat/auth-refresh")
        wait_for("Return to Meta", timeout=10.0)
        wait_for("Implement silent 15m token rotation", timeout=10.0)
        must_tap_desc("Type command")
        must_tap_desc("Command input")
        time.sleep(0.3)
        type_text("Add expiry unit test")
        time.sleep(0.3)
        must_tap_desc("Send command")
        wait_for("Updated agy worker", timeout=12.0)
        time.sleep(0.5)
        snap("09-talk-worktree.png")

        # 10 Open sibling dropdown inside worktree chat -> switch to # main
        must_tap_desc("Switch worktree or branch")
        wait_for("# main", timeout=10.0)
        wait_for("New worktree in keel", timeout=10.0)
        time.sleep(0.5)
        snap("10-sibling-dropdown.png")
        must_tap_text("# main")
        wait_for("keel · main", timeout=10.0)

        # 11 Return to Meta -> verify passive return-sync pill
        must_tap_desc("Return to Meta")
        wait_for("Meta Coordinator", timeout=10.0)
        wait_for("Synced from", timeout=10.0)
        time.sleep(0.5)
        snap("11-talk-meta-returned.png")

        # 12 Text composer @repo mention chips
        must_tap_desc("Type command")
        must_tap_desc("Command input")
        time.sleep(0.3)
        type_text("@")
        if "@api-gateway" not in dump():
            shell("input keyevent 77")  # KEYCODE_AT fallback
            time.sleep(0.3)
        wait_for("@api-gateway", timeout=10.0)
        wait_for("@keel", timeout=10.0)
        time.sleep(0.5)
        snap("12-composer-at-chips.png")
        dismiss_ime()
        if not tap_desc("Switch to voice", timeout=4.0):
            dismiss_ime()
            tap_desc("Switch to voice", timeout=3.0)

        # 13 Feed tab (webhooks + collab + approvals)
        must_tap_desc("Feed tab")
        wait_for("check_run.completed", timeout=10.0)
        time.sleep(0.5)
        snap("13-feed-webhooks.png")

        # 14 Voice Stage Overlay (sticky numbered target pills)
        must_tap_desc("Tap to speak")
        wait_for("Live Voice", timeout=10.0)
        wait_for("1 api-gateway", timeout=10.0)
        wait_for("2 keel", timeout=10.0)
        time.sleep(0.7)
        snap("14-voice-stage.png")
        must_tap_text("1 api-gateway")
        time.sleep(0.4)
        must_tap_desc("Close voice stage")

        # 15 Approve decision -> All clear -> Settings sheet
        must_tap_desc("Now tab")
        wait_for("Approve decision", timeout=10.0)
        must_tap_desc("Approve decision")
        wait_for("All clear", timeout=12.0)
        must_tap_desc("Connection and settings")
        wait_for("Porcelain Light", timeout=10.0)
        wait_for("Background Voice (Battery)", timeout=10.0)
        time.sleep(0.5)
        snap("15-settings-sheet.png")

        # 16 Switch to Porcelain Light -> Now light
        must_tap_desc("Porcelain Light")
        time.sleep(0.4)
        must_tap_desc("Close settings")
        wait_for("All clear", timeout=10.0)
        time.sleep(0.5)
        snap("16-now-light.png")

        # 17 Talk tab in Porcelain Light (Meta)
        must_tap_desc("Talk tab")
        time.sleep(0.4)
        ensure_in_meta()
        wait_for("Meta Coordinator", timeout=10.0)
        time.sleep(0.5)
        snap("17-talk-light.png")

        # 18 ChatTreeDrawer in Porcelain Light
        must_tap_desc("Open chat and worktree tree")
        wait_for("Chats & Worktrees", timeout=10.0)
        time.sleep(0.5)
        snap("18-drawer-light.png")
        must_tap_desc("Close drawer")

        print("[PASS] Android E2E + 18 screenshots complete")

    elif phase == "offline":
        tap_desc("Now tab", timeout=6.0)
        wait_for("reconnecting", timeout=20.0)
        print("[PASS] Android detected daemon offline -> reconnecting…")

    elif phase == "reconnect":
        wait_for("dev-linux", timeout=20.0)
        tap_desc("Talk tab", timeout=6.0)
        time.sleep(0.4)
        ensure_in_meta()
        xml = wait_for("Launched two isolated workers", timeout=15.0)
        count = xml.count("Launched two isolated workers")
        assert count == 1, f"Duplicate or missing chat entries after reconnect: count={count}"
        print(f"[PASS] Android reconnected cleanly with count={count} (zero duplicates)")


if __name__ == "__main__":
    main()
