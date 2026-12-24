#!/usr/bin/env python3
"""Headless Android E2E driver + 10-screenshot capture for Keel Precision redesign."""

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


def dump() -> str:
    shell("rm -f /sdcard/keel-ui.xml", check=False)
    for _ in range(4):
        shell("uiautomator dump /sdcard/keel-ui.xml", check=False)
        out = shell("cat /sdcard/keel-ui.xml", check=False)
        if "<hierarchy" in out:
            return html.unescape(out)
        time.sleep(0.5)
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


def center_of(xml: str, pattern: str) -> tuple[int, int] | None:
    m = re.search(pattern + r'[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"', xml)
    if not m:
        return None
    return (int(m.group(1)) + int(m.group(3))) // 2, (int(m.group(2)) + int(m.group(4))) // 2


def tap_desc(desc: str, timeout: float = 12.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        pos = center_of(dump(), rf'content-desc="{re.escape(desc)}"')
        if pos:
            tap(*pos)
            return True
        time.sleep(0.5)
    return False


def tap_text(txt: str, timeout: float = 12.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        pos = center_of(dump(), rf'text="{re.escape(txt)}"')
        if pos:
            tap(*pos)
            return True
        time.sleep(0.5)
    return False


def wait_for(substr: str, timeout: float = 18.0) -> str:
    deadline = time.time() + timeout
    last = ""
    while time.time() < deadline:
        last = dump()
        if substr in last:
            return last
        if 'package="android"' in last and 'text="Wait"' in last:
            pos = center_of(last, r'text="Wait"')
            if pos:
                print("[e2e] dismissing Android ANR dialog (Wait)")
                tap(*pos)
        time.sleep(0.5)
    texts = re.findall(r'text="([^"]+)"', last)
    raise AssertionError(
        f"Timed out waiting for '{substr}' in UI hierarchy. texts={texts[:20]}\n{last[:600]}"
    )


def type_text(s: str) -> None:
    safe = s.replace(" ", "%s").replace("&", "\\&").replace("?", "\\?").replace("=", "\\=")
    shell(f"input text {safe}")


def main() -> None:
    phase = sys.argv[1] if len(sys.argv) > 1 else "main"
    if phase == "main":
        shell("wm dismiss-keyguard", check=False)
        shell(f"pm clear {PKG}", check=False)
        shell(f"pm grant {PKG} android.permission.RECORD_AUDIO", check=False)
        shell(f"am start -W -n {PKG}/.MainActivity")

        # 01 Pairing
        wait_for("Scan pairing QR code", timeout=25.0)
        time.sleep(0.6)
        snap("01-pairing.png")

        assert tap_desc("Pair link input"), "pair input missing"
        time.sleep(0.3)
        type_text(PAIR_URL)
        time.sleep(0.3)
        shell("input keyevent 4")
        time.sleep(0.3)
        assert tap_desc("Connect"), "Connect missing"

        # 02 Now ready
        wait_for("Quiet bridge", timeout=15.0)
        time.sleep(0.5)
        snap("02-now-ready.png")

        # Send command via keyboard toggle
        assert tap_desc("Type command"), "keyboard button missing"
        assert tap_desc("Command input"), "command input missing"
        time.sleep(0.3)
        type_text("Fix auth refresh with two workers")
        time.sleep(0.3)
        assert tap_desc("Send command"), "send button missing"

        # 03 Now triage (Needs Decision + Grouped Active Mission card)
        wait_for("NEEDS YOUR DECISION", timeout=15.0)
        wait_for("Implement token refresh", timeout=10.0)
        time.sleep(0.5)
        snap("03-now-triage.png")

        # 04 Mission Workspace -> Workers
        assert tap_text("Refactor auth refresh flow"), "mission card missing"
        wait_for("Workers segment", timeout=10.0)
        time.sleep(0.5)
        snap("04-mission-workers.png")

        # 05 Mission Workspace -> Board
        assert tap_desc("Board segment"), "Board segment missing"
        wait_for("@worker-pi", timeout=10.0)
        time.sleep(0.5)
        snap("05-mission-board.png")

        # 06 Mission Workspace -> Changes (syntax-colored diff)
        assert tap_desc("Changes segment"), "Changes segment missing"
        wait_for("src/auth/refresh.ts", timeout=10.0)
        time.sleep(0.5)
        snap("06-mission-diff.png")

        # Back to Now -> Talk tab -> 07 clean Talk with citation chip
        assert tap_desc("Back"), "Back missing"
        wait_for("NEEDS YOUR DECISION", timeout=10.0)
        assert tap_desc("Talk tab"), "Talk tab missing"
        wait_for("Launched two isolated workers", timeout=10.0)
        time.sleep(0.5)
        snap("07-talk-clean.png")

        # Feed tab -> 08 webhooks + collab + approval pulse
        assert tap_desc("Feed tab"), "Feed tab missing"
        wait_for("check_run.completed", timeout=10.0)
        time.sleep(0.5)
        snap("08-feed-webhooks.png")

        # Voice Stage Overlay -> 09
        assert tap_desc("Tap to speak"), "Voice pill missing"
        wait_for("Live Voice", timeout=10.0)
        time.sleep(0.7)
        snap("09-voice-stage.png")
        assert tap_desc("Close voice stage"), "Close voice stage missing"

        # Back to Now -> Approve decision -> switch Porcelain Light -> 10
        assert tap_desc("Now tab"), "Now tab missing"
        wait_for("Approve decision", timeout=10.0)
        assert tap_desc("Approve decision"), "Approve button missing"
        wait_for("All clear", timeout=12.0)
        assert tap_desc("Connection and settings"), "Settings pill missing"
        wait_for("Porcelain Light", timeout=10.0)
        time.sleep(0.5)
        snap("11-settings-sheet.png")
        assert tap_desc("Porcelain Light"), "Porcelain toggle missing"
        time.sleep(0.4)
        assert tap_desc("Close settings"), "Close settings missing"
        wait_for("All clear", timeout=10.0)
        time.sleep(0.5)
        snap("10-now-light.png")
        print("[PASS] Android Expressive E2E + 11 screenshots complete")

    elif phase == "offline":
        wait_for("reconnecting", timeout=18.0)
        print("[PASS] Android detected daemon offline -> reconnecting…")

    elif phase == "reconnect":
        wait_for("dev-linux", timeout=18.0)
        assert tap_desc("Talk tab"), "Talk tab missing on reconnect"
        xml = wait_for("Launched two isolated workers", timeout=15.0)
        count = xml.count("Launched two isolated workers")
        assert count <= 1, f"Duplicate chat entries after reconnect: count={count}"
        print(f"[PASS] Android reconnected cleanly with count={count} (zero duplicates)")


if __name__ == "__main__":
    main()
