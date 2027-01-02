#!/usr/bin/env python3
"""Check Antigravity's --hook-guard. The sample commands are only classified, never run.

  python3 tests/test_agy_guard.py                      # the Python version
  python3 tests/test_agy_guard.py path/to/agy-statusline  # and the compiled one
"""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

CASES = [
    ("deny", "rm -rf /"),
    ("deny", "rm -rf /*"),
    ("deny", "rm -r -f /"),
    ("deny", "rm -rf ~"),
    ("deny", "rm -rf ~/"),
    ("deny", "rm -Rf $HOME"),
    ("deny", "sudo -u root rm -rf / --no-preserve-root"),
    ("deny", "cd /tmp && rm -rf /home/someone"),
    ("deny", 'bash -c "rm -rf /"'),
    ("deny", "Remove-Item -Recurse -Force C:\\"),
    ("deny", 'Remove-Item -Recurse -Force "C:\\"'),
    ("deny", "Remove-Item C:\\* -Recurse"),
    ("deny", "rm -r -fo D:\\"),
    ("deny", "rd /s /q D:\\"),
    ("deny", 'pwsh -NoProfile -Command "Remove-Item $env:USERPROFILE -Recurse -Force"'),
    ("deny", "format D: /q"),
    ("deny", "git push --force origin main"),
    ("deny", "git push -f origin main"),
    ("deny", "git push origin +main"),
    ("deny", "git push origin +HEAD:refs/heads/master"),
    ("deny", "git -C D:/repo push origin HEAD:main --force"),
    ("ask", "git push --force"),
    ("ask", "git push -f origin HEAD"),
    ("ask", "git reset --hard HEAD~1"),
    ("ask", "git clean -xfd"),
    ("ask", "git clean -f"),
    ("ask", "git commit --no-verify -m x"),
    ("ask", "git commit -nm x"),
    ("ask", "git status; git reset --hard"),
    (None, "rm -rf /tmp/build"),
    (None, "rm -rf node_modules"),
    (None, "rm file.txt"),
    (None, "Remove-Item -Recurse -Force D:\\sandboxes\\foo\\build"),
    (None, "Remove-Item -Force C:\\temp\\a.txt"),
    (None, "rd /s /q build"),
    (None, 'echo "format c: disk"'),
    (None, 'git commit -m "explain git reset --hard and rm -rf /"'),
    (None, "git push origin main"),
    (None, "git push --force origin feat/main-menu"),
    (None, "git push --force-with-lease origin feat/x"),
    (None, "git clean -nfd"),
    (None, "git status"),
    (None, "dotnet format --verify-no-changes"),
    (None, ""),
]


def main():
    script = Path(__file__).parent.parent / "home/dot_gemini/antigravity-cli/statusline.py"
    spec = importlib.util.spec_from_file_location("agy_statusline", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    runners = {"python": lambda payload: mod._run_hook_guard(json.loads(payload))}
    if len(sys.argv) > 1:
        runners["compiled"] = lambda payload: subprocess.run(
            [sys.argv[1], "--hook-guard"], input=payload, capture_output=True, text=True, encoding="utf-8", check=True
        ).stdout

    failed = 0
    for name, run in runners.items():
        for want, cmd in CASES:
            out = json.loads(run(json.dumps({"toolCall": {"args": {"CommandLine": cmd}}})))
            # No opinion must be {}: an explicit "allow" skips the normal permission checks.
            if out.get("decision") != want or (want is None and out):
                failed += 1
                print(f"FAIL {name}: {cmd!r}: want {want}, got {out}")
        print(f"{name}: {len(CASES)} commands checked")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
