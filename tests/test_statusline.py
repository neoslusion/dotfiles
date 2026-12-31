#!/usr/bin/env python3
"""Check the Claude status line's git and limit warnings in a throwaway repo, and the icons of
both the Claude and Antigravity status lines.

  python3 tests/test_statusline.py                       # the Python version
  python3 tests/test_statusline.py path/to/cc-statusline  # and the compiled one
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

SCRIPT = Path(__file__).parent.parent / "home/dot_claude/statusline.py"
AGY = SCRIPT.parent.parent / "dot_gemini/antigravity-cli"
SOURCES = [SCRIPT, SCRIPT.with_name("cc-statusline.rs"), AGY / "statusline.py", AGY / "agy-statusline.rs"]
# Icons JetBrainsMono Nerd Font has and draws within one cell. Any other is borrowed from a wider font,
# or is a wide Nerd Font icon, and overlaps the text beside it. Measure a new one before adding it.
ICONS = set("\u00b7\u00bb\u2014\u2191\u2193\u21a9\u21e5\u2261\u2502\u25a0\u25a1\u25d4\u26a0\u2736\ue0a0"
            "\u21c9\u2295\u25b2\u25b6\u25b8\u25c6\u25c7\u25c8\u25cc\u2717")
RED_BOLD = "\x1b[1;38;2;255;108;106m"
HOUR = 3600


def git(repo, *args, ago=0):
    stamp = f"{int(time.time()) - ago} +0000"
    env = {**os.environ, "GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp}
    cfg = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
    subprocess.run(["git", "-C", str(repo), *cfg, *args], env=env, check=True, capture_output=True)


def change(repo, text, ago):
    f = repo / "a b.txt"
    f.write_text(text)
    t = time.time() - ago
    os.utime(f, (t, t))


def limit(pct, resets_in):
    return {"used_percentage": pct, "resets_at": int(time.time()) + resets_in}


def wide_icons(source):
    text = source.read_text(encoding="utf-8")
    escaped = {chr(int(x, 16)) for x in re.findall(r"\\u\{?([0-9A-Fa-f]{4})", text)}
    return {c for c in escaped | set(text) if ord(c) > 0x7F} - ICONS


def check(cmd):
    failed = []

    def want(name, ok, out):
        if not ok:
            failed.append(name)
            print(f"FAIL {name}: {out!a}")

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        repo = Path(tmp) / "repo"
        repo.mkdir()

        def render(fresh=True, width=160, **extra):
            # Each fresh render starts without the 15 s git cache.
            cache = Path(tmp) / "cache"
            if fresh and cache.exists():
                for f in cache.iterdir():
                    f.unlink()
            cache.mkdir(exist_ok=True)
            data = {"terminal_width": width, "workspace": {"current_dir": str(repo)}, **extra}
            env = {**os.environ, "TEMP": str(cache), "TMP": str(cache), "TMPDIR": str(cache), "CC_STATUSLINE_CACHE": str(cache)}
            raw = subprocess.run(cmd, input=json.dumps(data), env=env, capture_output=True, text=True, encoding="utf-8", check=True).stdout
            return raw, re.sub(r"\x1b\[[0-9;]*m", "", raw)

        git(repo, "init", "-q", "-b", "main")
        change(repo, "one", 0)
        git(repo, "add", ".")
        git(repo, "commit", "-qm", "one", ago=5 * HOUR)

        raw, txt = render()
        want("clean main is not red", RED_BOLD not in raw, raw)
        want("clean tree has no age", " \u00b7 " not in txt, txt)

        change(repo, "two!", 3 * HOUR)
        raw, txt = render()
        want("dirty main is red", RED_BOLD + "\ue0a0 main" in raw, raw)
        want("age comes from the changed file", "*1 \u00b7 3h" in txt, txt)
        want("age survives the cache", "*1 \u00b7 3h" in render(fresh=False)[1], txt)
        want("narrow hides the age", " \u00b7 " not in render(width=90)[1], txt)

        change(repo, "three", 9 * HOUR)
        want("age never predates the last commit", "*1 \u00b7 5h" in render()[1], render()[1])

        change(repo, "four", 60)
        want("new work has no age", " \u00b7 " not in render()[1], render()[1])

        git(repo, "switch", "-qc", "feat/x")
        raw, txt = render()
        want("dirty feature branch is not red", RED_BOLD not in raw and "feat/x *1" in txt, raw)

        for name, limits, expect in [
            ("fast pace: 60% after 2h", {"five_hour": limit(60, 3 * HOUR + 30)}, "\u26a0 empty in 1h19m"),
            ("slow pace: 30% after 4h", {"five_hour": limit(30, HOUR)}, None),
            ("too early: 15% after 10m", {"five_hour": limit(15, 5 * HOUR - 600)}, None),
            ("used up", {"five_hour": limit(100, HOUR)}, None),
            ("week: 80% after 4 days", {"seven_day": limit(80, 3 * 24 * HOUR + 30)}, "\u26a0 empty in 23h59m"),
            ("just before the reset: 12% on day one", {"seven_day": limit(12, 7 * 24 * HOUR - 70_000)}, None),
            ("just before the reset: 42% after 2h", {"five_hour": limit(42, 3 * HOUR)}, None),
        ]:
            txt = render(rate_limits=limits)[1]
            want(name, (expect in txt) if expect else ("empty in" not in txt), txt)

        both = {"five_hour": limit(20, 4 * HOUR), "seven_day": limit(12, 6 * 24 * HOUR)}
        txt = render(rate_limits=both)[1]
        want("limits show their reset", "5h 20% \u25d4 4h  \u2502  7d 12% \u25d4 6d" in txt, txt)
        window = {"context_window_size": 1_000_000, "used_percentage": 30, "total_input_tokens": 60_000,
                  "current_usage": {"input_tokens": 6_000, "cache_read_input_tokens": 54_000}}
        txt = render(context_window=window, cost={"total_cost_usd": 1.5, "total_lines_added": 3, "total_lines_removed": 1})[1]
        want("one space between items, two around a divider", not re.search(r"(?<!\u2502)  (?!\u2502)", txt.strip()), txt)
        txt = render(width=90, rate_limits=both)[1]
        want("narrow shows only the share used", "5h 20% 7d 12%" in txt, txt)

        txt = render(cost={"total_cost_usd": 1.5, "total_duration_ms": 7_200_000})[1]
        want("session time is gone", "$1.50" in txt and "2h00m" not in txt, txt)
    return failed


if __name__ == "__main__":
    commands = {"python": [sys.executable, str(SCRIPT)]}
    if len(sys.argv) > 1:
        commands["compiled"] = [os.path.abspath(sys.argv[1])]
    bad = 0
    for source in SOURCES:
        if wide := wide_icons(source):
            bad += 1
            print(f"FAIL {source.parent.name}/{source.name} uses icons that may not fit one cell: {ascii(sorted(wide))}")
    for label, command in commands.items():
        n = len(check(command))
        bad += n
        print(f"{label}: {n} failed")
    sys.exit(1 if bad else 0)
