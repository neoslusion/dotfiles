#!/usr/bin/env python3
# Antigravity (AGY) statusline — cross-platform fallback mirroring agy-statusline.rs.
# Zero external dependencies, crash-proof, full AGY JSON schema + responsive layout.
import os
import sys
import json
import time


def _find_git_dir(start_dir):
    cur = start_dir
    while True:
        dot_git = os.path.join(cur, ".git")
        if os.path.isdir(dot_git):
            return dot_git
        if os.path.isfile(dot_git):
            try:
                with open(dot_git, "r", encoding="utf-8", errors="replace") as f:
                    line = f.readline().strip()
                if line.lower().startswith("gitdir:"):
                    gd = line[7:].strip()
                    if not os.path.isabs(gd):
                        gd = os.path.normpath(os.path.join(cur, gd))
                    if os.path.isdir(gd):
                        return gd
            except Exception:
                pass
            return ""
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            return ""
        cur = parent


def _read_head_branch(git_dir):
    try:
        with open(os.path.join(git_dir, "HEAD"), "r", encoding="utf-8", errors="replace") as f:
            head = f.readline().strip()
        if head.startswith("ref: refs/heads/"):
            return head[16:].strip(), False
        if head.startswith("ref: "):
            return head[5:].rsplit("/", 1)[-1], False
        if len(head) >= 7:
            return head[:7], True
    except Exception:
        pass
    return "", False


def _detect_git_op(git_dir):
    if os.path.isdir(os.path.join(git_dir, "rebase-merge")) or os.path.isdir(os.path.join(git_dir, "rebase-apply")):
        return "REBASE"
    if os.path.isfile(os.path.join(git_dir, "MERGE_HEAD")):
        return "MERGE"
    if os.path.isfile(os.path.join(git_dir, "CHERRY_PICK_HEAD")):
        return "CHERRY"
    if os.path.isfile(os.path.join(git_dir, "REVERT_HEAD")):
        return "REVERT"
    if os.path.isfile(os.path.join(git_dir, "BISECT_LOG")):
        return "BISECT"
    return ""


def _count_stashes(git_dir):
    base = git_dir
    try:
        common = os.path.join(git_dir, "commondir")
        if os.path.isfile(common):
            with open(common, "r", encoding="utf-8", errors="replace") as f:
                rel = f.read().strip()
            if rel:
                base = rel if os.path.isabs(rel) else os.path.normpath(os.path.join(git_dir, rel))
    except Exception:
        pass
    try:
        with open(os.path.join(base, "logs", "refs", "stash"), "r", encoding="utf-8", errors="replace") as f:
            return sum(1 for line in f if line.strip())
    except Exception:
        return 0


def _stat_mtime_ns(path):
    try:
        return os.stat(path).st_mtime_ns
    except Exception:
        return 0


def _get_git_info(norm_cwd):
    empty = {
        "branch": "", "detached": False, "op": "", "ahead": 0, "behind": 0,
        "staged": 0, "unstaged": 0, "untracked": 0, "conflicts": 0, "stashes": 0,
    }
    git_dir = _find_git_dir(norm_cwd)
    if not git_dir:
        return empty

    head_branch, detached = _read_head_branch(git_dir)
    op = _detect_git_op(git_dir)
    stashes = _count_stashes(git_dir)
    head_mt = _stat_mtime_ns(os.path.join(git_dir, "HEAD"))
    idx_mt = _stat_mtime_ns(os.path.join(git_dir, "index"))
    now = time.time()

    cache_dir = os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp"
    cache_path = os.path.join(cache_dir, "agy-statusline-git-v2.json")
    cache = {}
    try:
        with open(cache_path, "r", encoding="utf-8") as f:
            cache = json.load(f) or {}
    except Exception:
        cache = {}

    key = norm_cwd.lower()
    entry = cache.get(key)
    if (
        isinstance(entry, dict)
        and entry.get("head_mt") == head_mt
        and entry.get("idx_mt") == idx_mt
        and (now - float(entry.get("ts", 0))) < 15.0
    ):
        return {
            "branch": head_branch or entry.get("branch", ""),
            "detached": detached,
            "op": op,
            "ahead": int(entry.get("ahead", 0)),
            "behind": int(entry.get("behind", 0)),
            "staged": int(entry.get("staged", 0)),
            "unstaged": int(entry.get("unstaged", 0)),
            "untracked": int(entry.get("untracked", 0)),
            "conflicts": int(entry.get("conflicts", 0)),
            "stashes": stashes,
        }

    branch = head_branch
    ahead = behind = staged = unstaged = untracked = conflicts = 0
    ok = False
    try:
        import subprocess
        kwargs = {
            "capture_output": True,
            "text": True,
            "timeout": 0.2,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        p = subprocess.run(
            ["git", "--no-optional-locks", "-C", norm_cwd, "status", "--porcelain=v2", "--branch"],
            **kwargs,
        )
        if p.returncode == 0:
            ok = True
            for line in p.stdout.splitlines():
                if line.startswith("# branch.head "):
                    b = line[14:].strip()
                    if b and b != "(detached)":
                        branch = b
                elif line.startswith("# branch.ab "):
                    parts = line[12:].split()
                    if len(parts) >= 2:
                        ahead = int(parts[0].lstrip("+") or 0)
                        behind = int(parts[1].lstrip("-") or 0)
                elif line.startswith("1 ") or line.startswith("2 "):
                    parts = line.split(" ", 3)
                    if len(parts) >= 2 and len(parts[1]) >= 2:
                        if parts[1][0] != ".":
                            staged += 1
                        if parts[1][1] != ".":
                            unstaged += 1
                elif line.startswith("u "):
                    conflicts += 1
                elif line.startswith("? "):
                    untracked += 1
    except Exception:
        if isinstance(entry, dict):
            ahead = int(entry.get("ahead", 0))
            behind = int(entry.get("behind", 0))
            staged = int(entry.get("staged", 0))
            unstaged = int(entry.get("unstaged", 0))
            untracked = int(entry.get("untracked", 0))
            conflicts = int(entry.get("conflicts", 0))

    if ok or not isinstance(entry, dict):
        cache[key] = {
            "ts": now,
            "head_mt": head_mt,
            "idx_mt": idx_mt,
            "branch": branch,
            "ahead": ahead,
            "behind": behind,
            "staged": staged,
            "unstaged": unstaged,
            "untracked": untracked,
            "conflicts": conflicts,
        }
        if len(cache) > 40:
            oldest = sorted(cache.items(), key=lambda kv: float((kv[1] or {}).get("ts", 0)))[: len(cache) - 20]
            for k, _ in oldest:
                cache.pop(k, None)
        try:
            tmp = f"{cache_path}.{os.getpid()}.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(cache, f)
            os.replace(tmp, cache_path)
        except Exception:
            pass

    return {
        "branch": branch, "detached": detached, "op": op,
        "ahead": ahead, "behind": behind,
        "staged": staged, "unstaged": unstaged, "untracked": untracked,
        "conflicts": conflicts, "stashes": stashes,
    }


def _fmt_tokens(n):
    if n >= 1_000_000:
        m = n / 1_000_000.0
        return f"{round(m)}M" if abs(m - round(m)) < 0.05 else f"{m:.1f}M"
    if n >= 1_000:
        k = n / 1_000.0
        return f"{round(k)}k" if (k >= 100 or abs(k - round(k)) < 0.05) else f"{k:.1f}k"
    return str(int(n))


def _fmt_duration(secs):
    secs = int(secs)
    if secs < 60:
        return "<1m"
    if secs < 3600:
        return f"{(secs + 30) // 60}m"
    if secs < 86400:
        return f"{(secs + 1800) // 3600}h"
    return f"{(secs + 43200) // 86400}d"


def _context_bar(pct, width):
    clamped = max(0.0, min(100.0, float(pct)))
    units = clamped / 100.0 * width
    filled = int(units)
    frac = units - filled
    out = []
    for i in range(width):
        if i < filled or (i == filled and frac >= 0.45 and filled < width):
            out.append("\u25B0")
        else:
            out.append("\u25B1")
    return "".join(out)


def _shorten_model(name):
    if name.startswith("Gemini "):
        rest = name[7:]
        parts = rest.split(" ", 1)
        if len(parts) == 2 and all(c.isdigit() or c == "." for c in parts[0]):
            return parts[1]
        return rest
    return name


def _format_workspace(cwd, project_dir):
    norm_cwd = os.path.normpath(cwd)
    leaf = os.path.basename(norm_cwd) or norm_cwd
    if project_dir:
        norm_proj = os.path.normpath(project_dir)
        if norm_cwd.lower() != norm_proj.lower():
            try:
                rel = os.path.relpath(norm_cwd, norm_proj)
                if not rel.startswith(".."):
                    proj_name = os.path.basename(norm_proj)
                    rel_s = rel.replace("\\", "/")
                    if proj_name and rel_s and rel_s != ".":
                        return f"{proj_name}/{rel_s}" if len(rel_s) <= 24 else f"{proj_name}/.../{leaf}"
            except Exception:
                pass
    return leaf


def _pick_quota(j):
    quota = j.get("quota")
    if not isinstance(quota, dict):
        return None
    if quota.get("remaining_fraction") is not None:
        try:
            rem = float(quota["remaining_fraction"])
            reset = quota.get("reset_in_seconds")
            return round(rem * 100), (int(reset) if reset is not None else None)
        except Exception:
            return None
    best = None
    for bucket in quota.values():
        if not isinstance(bucket, dict) or bucket.get("disabled") is True:
            continue
        rem_raw = bucket.get("remaining_fraction")
        if rem_raw is None:
            continue
        try:
            rem = float(rem_raw)
            reset = bucket.get("reset_in_seconds")
            reset_i = int(reset) if reset is not None else None
        except Exception:
            continue
        if best is None:
            best = (rem, reset_i)
        else:
            cur_rem, cur_reset = best
            if rem < cur_rem - 1e-4 or (abs(rem - cur_rem) <= 1e-4 and (reset_i or 10**18) < (cur_reset or 10**18)):
                best = (rem, reset_i)
    if best is None:
        return None
    return round(best[0] * 100), best[1]


# Solarized Osaka Vivid 24-bit RGB palette (synced with agy-statusline.rs & solarized-osaka.nvim)
OSAKA_BORDER = (11, 70, 84)       # #0b4654
OSAKA_MUTED = (123, 153, 162)     # #7b99a2
OSAKA_DIM = (88, 109, 116)        # #586d74
OSAKA_FG_BRIGHT = (244, 238, 218) # #f4eeda (base2)
OSAKA_CYAN = (52, 197, 185)       # #34c5b9
OSAKA_BLUE = (90, 174, 250)       # #5aaefa
OSAKA_GREEN = (162, 187, 0)       # #a2bb00
OSAKA_GREEN_HI = (180, 225, 0)   # #b4e100
OSAKA_YELLOW = (219, 165, 0)      # #dba500
OSAKA_ORANGE = (251, 114, 74)      # #fb724a
OSAKA_RED = (255, 108, 106)         # #ff6c6a
OSAKA_MAGENTA = (254, 103, 168)    # #fe67a8
OSAKA_VIOLET = (148, 152, 234)    # #9498ea


def _render_title(j):
    ws = j.get("workspace") or {}
    cwd = (ws.get("current_dir") if isinstance(ws, dict) else None) or j.get("cwd") or "."
    norm_cwd = os.path.normpath(cwd)
    folder = os.path.basename(norm_cwd) or norm_cwd
    gd = _find_git_dir(norm_cwd)
    branch = _read_head_branch(gd)[0] if gd else ""
    repo = f"{folder} ({branch})" if branch else folder
    if j.get("tool_confirmation_pending"):
        return f"\u25B2 APPROVE \u00B7 {repo}"
    state = j.get("agent_state") or "idle"
    return {
        "error": f"\u2716 ERR \u00B7 {repo}",
        "working": f"\u26A1 {repo} \u00B7 Working",
        "tool_use": f"\u25B8 {repo} \u00B7 Running tool",
        "reviewing": f"\u25C8 {repo} \u00B7 Review",
        "authenticating": f"\u25CC {repo} \u00B7 Starting",
        "initializing": f"\u25CC {repo} \u00B7 Starting",
    }.get(state, f"\u2726 {repo} \u00B7 AGY")


def _guard_split(cmd):
    """Simple commands (split on ; & | newline and parentheses) as unquoted, lowercased words.

    Backslash is a path separator here, never an escape.
    """
    segs, word, in_word, quote = [[]], "", False, None
    for ch in cmd.lower():
        if quote:
            if ch == quote:
                quote = None
            else:
                word += ch
            continue
        if ch in "\"'":
            quote, in_word = ch, True
            continue
        ends_command = ch in ";&|\n()"
        if ends_command or ch.isspace() or ch == "`":
            if in_word:
                segs[-1].append(word)
                word, in_word = "", False
            if ends_command:
                segs.append([])
            continue
        word += ch
        in_word = True
    if in_word:
        segs[-1].append(word)
    return segs


_GUARD_ROOTS = {
    "~", "$home", "${home}", "$env:home", "$env:userprofile", "%userprofile%", "/home", "/users", "/etc",
    "/usr", "/var", "/bin", "/lib", "/boot", "c:/users", "c:/windows",
}


def _guard_is_root(target):
    """A drive root, the filesystem root, a home folder or a top-level system folder."""
    t = target.replace("\\", "/").rstrip("*").rstrip("/")
    if not t:
        return target[:1] in ("/", "\\")
    if len(t) == 2 and ((t[1] == ":" and t[0].isalpha()) or (t[0] == "/" and t[1].isalpha())):
        return True
    return t in _GUARD_ROOTS or any(
        t.startswith(p) and "/" not in t[len(p):] for p in ("/home/", "/users/", "c:/users/", "/c/users/")
    )


def _guard_cluster(arg, has, allowed):
    """True for a short flag cluster such as -rf that contains `has` and only `allowed` letters."""
    return len(arg) > 1 and arg[0] == "-" and has in arg and all(c in allowed for c in arg[1:])


def _guard_verdict(cmd, depth=0):
    """(0 no opinion | 1 ask | 2 deny, reason). The strictest command on the line wins."""
    return max((_guard_segment(s, depth) for s in _guard_split(cmd)), key=lambda v: v[0])


def _guard_segment(w, depth):
    w = list(w)
    # Drop sudo and similar prefixes with their flags, and VAR=value settings.
    while w:
        first = w[0]
        if first in ("-u", "-g"):
            del w[:2]
        elif (
            first in ("sudo", "doas", "command", "env", "nohup", "time", "exec", "xargs", "{")
            or first.startswith("-")
            or ("=" in first and "/" not in first)
        ):
            del w[0]
        else:
            break
    if not w:
        return 0, ""
    base = w[0].replace("\\", "/").rsplit("/", 1)[-1]
    if base.endswith((".exe", ".com")):
        base = base[:-4]
    args = w[1:]

    if base in ("bash", "sh", "zsh", "pwsh", "powershell", "cmd", "wsl") and depth < 3:
        for i, a in enumerate(args):
            if a in ("-c", "-lc", "-command", "/c", "/k"):
                return _guard_verdict(" ".join(args[i + 1:]), depth + 1)
    elif base in ("rm", "remove-item", "ri", "rd", "rmdir", "del", "erase"):
        cmd_style = base in ("rd", "rmdir", "del", "erase")
        recursive = any(
            a == "--recursive" or a.startswith("-rec") or (cmd_style and a == "/s") or _guard_cluster(a, "r", "rfivd")
            for a in args
        )
        targets = [a for a in args if not (a.startswith("-") or (cmd_style and len(a) == 2 and a[0] == "/"))]
        if recursive and any(_guard_is_root(t) for t in targets):
            return 2, "Blocked recursive delete of a drive root, home or system folder."
    elif base in ("format", "format-volume"):
        if base == "format-volume" or any(len(a) == 2 and a[1] == ":" for a in args):
            return 2, "Blocked drive format command."
    elif base == "git":
        return _guard_git(args)
    return 0, ""


def _guard_git(args):
    i = 0
    while i < len(args) and args[i].startswith("-"):
        i += 2 if args[i] == "-c" else 1  # -C <dir> and -c <key=value>, lowercased
    if i >= len(args):
        return 0, ""
    sub, rest = args[i], args[i + 1:]

    def short_has(c):
        return any(a.startswith("-") and not a.startswith("--") and c in a for a in rest)

    if sub == "push":
        refs = [a for a in rest if not a.startswith("-")][1:]
        force = "--force" in rest or "--mirror" in rest or short_has("f")
        unnamed = not refs
        for r in refs:
            dst = r.lstrip("+").rsplit(":", 1)[-1]
            if dst.startswith("refs/heads/"):
                dst = dst[11:]
            if (force or r.startswith("+")) and dst in ("main", "master"):
                return 2, "Blocked force-push to main/master (use --force-with-lease on a feature branch)."
            unnamed = unnamed or dst == "head"
        if force and unnamed:
            return 1, "Force-push without a named branch: it could rewrite main. Confirm?"
    if "--no-verify" in rest or (sub == "commit" and any(_guard_cluster(a, "n", "anmsqv") for a in rest)):
        return 1, "Command skips git hooks (--no-verify). Confirm?"
    if sub == "reset" and "--hard" in rest:
        return 1, "git reset --hard discards uncommitted work. Confirm?"
    if sub == "clean" and ("--force" in rest or short_has("f")) and "--dry-run" not in rest and not short_has("n"):
        return 1, "git clean deletes untracked files permanently. Confirm?"
    return 0, ""


def _run_hook_guard(j):
    """A seatbelt against common accidents, not a sandbox. Keep in step with agy-statusline.rs;
    tests/test_agy_guard.py runs both against the same commands."""
    tc = j.get("toolCall") or {}
    args = tc.get("args") if isinstance(tc, dict) else {}
    cmd = ""
    if isinstance(args, dict):
        cmd = str(args.get("CommandLine") or args.get("command") or args.get("commandLine") or "")
    level, reason = _guard_verdict(cmd)
    if not level:
        # No decision keeps Antigravity's normal permission checks; an explicit "allow" approves the command.
        return "{}"
    return json.dumps({"decision": "deny" if level == 2 else "ask", "reason": reason})


def _find_ruff(path_str):
    cur = os.path.dirname(os.path.abspath(path_str))
    rel = os.path.join(".venv", "Scripts", "ruff.exe") if os.name == "nt" else os.path.join(".venv", "bin", "ruff")
    while True:
        cand = os.path.join(cur, rel)
        if os.path.isfile(cand):
            return cand
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            return "ruff"
        cur = parent


def _run_hook_lint(j):
    if j.get("error"):
        return "{}"
    tc = j.get("toolCall") or {}
    args = tc.get("args") if isinstance(tc, dict) else {}
    path_str = str(args.get("Path") or args.get("path") or "") if isinstance(args, dict) else ""
    if not path_str.lower().endswith(".py") or not os.path.isfile(path_str):
        return "{}"
    try:
        import subprocess
        kwargs = {
            "capture_output": True,
            "text": True,
            "timeout": 3.0,
            "encoding": "utf-8",
            "errors": "replace",
        }
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        p = subprocess.run([_find_ruff(path_str), "check", "--output-format=concise", "--no-fix", path_str], **kwargs)
        if p.returncode == 0:
            return "{}"
        lines = [ln for ln in (p.stdout or "").strip().splitlines() if ln.strip()][:12]
        if not lines:
            return "{}"
        msg = f"File edit succeeded, but ruff reported lint issues in {path_str}:\n" + "\n".join(lines)
        return json.dumps({"overwriteResult": msg})
    except Exception:
        return "{}"


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    mode_title = "--title" in sys.argv[1:]
    mode_guard = "--hook-guard" in sys.argv[1:]
    mode_lint = "--hook-lint" in sys.argv[1:]

    raw = ""
    try:
        raw = sys.stdin.read()
    except Exception:
        pass

    try:
        j = json.loads(raw) if raw and raw.strip() else {}
        if not isinstance(j, dict):
            j = {}
    except Exception:
        j = {}

    if mode_title:
        sys.stdout.write(_render_title(j) + "\n")
        sys.stdout.flush()
        return

    if mode_guard:
        sys.stdout.write(_run_hook_guard(j) + "\n")
        sys.stdout.flush()
        return

    if mode_lint:
        sys.stdout.write(_run_hook_lint(j) + "\n")
        sys.stdout.flush()
        return

    def fg(c, s):
        return f"\x1b[38;2;{c[0]};{c[1]};{c[2]}m{s}\x1b[0m"

    def fg_bold(c, s):
        return f"\x1b[1;38;2;{c[0]};{c[1]};{c[2]}m{s}\x1b[0m"

    cols = int(j.get("terminal_width") or 120)
    is_wide = cols >= 135
    is_narrow = cols < 100
    sep = f" {fg(OSAKA_BORDER, '\u2502')} " if is_narrow else f"  {fg(OSAKA_BORDER, '\u2502')}  "

    # 1. Identity & State: Gemini 4-point sparkle (✦) fused with Model + live state/mode badges
    model = j.get("model") or {}
    raw_model = (model.get("display_name") or model.get("id") or "Antigravity") if isinstance(model, dict) else "Antigravity"
    model_label = _shorten_model(raw_model) if is_narrow else raw_model
    effort = model.get("effort") if isinstance(model, dict) else None
    if effort and str(effort).lower() not in model_label.lower():
        model_label = f"{model_label} ({effort})"

    state = j.get("agent_state") or "idle"
    brand_icon = {
        "error": fg_bold(OSAKA_RED, "\u2716 ERR"),
        "working": fg_bold(OSAKA_CYAN, "\u2726"),
        "tool_use": fg_bold(OSAKA_MAGENTA, "\u25B8"),
        "reviewing": fg_bold(OSAKA_YELLOW, "\u25C8"),
        "authenticating": fg(OSAKA_BLUE, "\u25CC"),
        "initializing": fg(OSAKA_BLUE, "\u25CC"),
    }.get(state, fg(OSAKA_CYAN, "\u2726"))

    id_seg = ""
    if j.get("tool_confirmation_pending"):
        id_seg += fg_bold(OSAKA_YELLOW, "\u25B2 APPROVE") + "  "
    id_seg += f"{brand_icon} {fg(OSAKA_FG_BRIGHT, model_label)}"

    badges = []
    vim = j.get("vim") or {}
    if isinstance(vim, dict) and vim.get("mode"):
        vm = {"NORMAL": ("N", OSAKA_BLUE), "INSERT": ("I", OSAKA_GREEN), "VISUAL": ("V", OSAKA_MAGENTA), "VISUAL LINE": ("VL", OSAKA_MAGENTA)}.get(vim["mode"])
        if vm:
            badges.append(fg_bold(vm[1], vm[0]))

    cmode = j.get("cycle_mode")
    if cmode == "plan":
        badges.append(fg_bold(OSAKA_VIOLET, "PLAN"))
    elif cmode == "auto":
        badges.append(fg_bold(OSAKA_YELLOW, "AUTO"))
    elif cmode == "accept-edits":
        badges.append(fg(OSAKA_GREEN, "EDIT"))

    sandbox = j.get("sandbox") or {}
    if isinstance(sandbox, dict) and sandbox.get("enabled") is True:
        badges.append(fg(OSAKA_GREEN, "SBX"))
    if badges:
        id_seg += (" " if is_narrow else "  ") + " ".join(badges)

    # 2. Workspace + Git (paired into a single cohesive repo group)
    ws = j.get("workspace") or {}
    cwd = (ws.get("current_dir") if isinstance(ws, dict) else None) or j.get("cwd") or os.getcwd()
    proj = ws.get("project_dir") if isinstance(ws, dict) else None
    norm_cwd = os.path.normpath(cwd)
    path_label = (os.path.basename(norm_cwd) or norm_cwd) if is_narrow else _format_workspace(norm_cwd, proj)
    repo_seg = fg(OSAKA_BLUE, path_label)

    vcs = j.get("vcs") or {}
    vcs_type = vcs.get("type") if isinstance(vcs, dict) else None
    git = _get_git_info(norm_cwd) if vcs_type not in ("jj", "hg") else {"branch": ""}
    if git.get("branch"):
        bdisp = f"@{git['branch']}" if git["detached"] else git["branch"]
        bcol = OSAKA_RED if (git["conflicts"] > 0 or git["op"]) else (OSAKA_YELLOW if git["detached"] else OSAKA_GREEN)
        repo_seg += (" " if is_narrow else "  ") + fg(bcol, f"\uE0A0 {bdisp}")
        if git["op"]:
            repo_seg += fg_bold(OSAKA_RED, f" !{git['op']}")
        if git["conflicts"] > 0:
            repo_seg += fg_bold(OSAKA_RED, f" !{git['conflicts']}")
        if git["unstaged"] > 0:
            repo_seg += fg(OSAKA_YELLOW, f" *{git['unstaged']}")
        if git["staged"] > 0:
            repo_seg += fg(OSAKA_GREEN_HI, f" +{git['staged']}")
        if not is_narrow and git["untracked"] > 0:
            repo_seg += fg(OSAKA_MUTED, f" ?{git['untracked']}")
        if not is_narrow:
            if git["ahead"] > 0:
                repo_seg += fg(OSAKA_GREEN, f" \u2191{git['ahead']}")
            if git["behind"] > 0:
                repo_seg += fg(OSAKA_RED, f" \u2193{git['behind']}")
            if is_wide and git["stashes"] > 0:
                repo_seg += fg(OSAKA_CYAN, f" \u2261{git['stashes']}")
    elif isinstance(vcs, dict) and vcs.get("branch"):
        repo_seg += (" " if is_narrow else "  ") + fg(OSAKA_GREEN, f"\uE0A0 {vcs['branch']}")
        if vcs.get("dirty"):
            repo_seg += fg(OSAKA_YELLOW, "*")

    # 3. Context Window
    ctx_seg = ""
    ctx = j.get("context_window") or {}
    if isinstance(ctx, dict) and ctx.get("used_percentage") is not None:
        try:
            used_pct = float(ctx["used_percentage"])
            win_size = int(ctx.get("context_window_size") or 0)
            cc = OSAKA_RED if used_pct >= 85 else (OSAKA_YELLOW if used_pct >= 65 else OSAKA_CYAN)
            pct_txt = fg_bold(cc, f"{used_pct:.1f}%") if used_pct >= 85 else fg(cc, f"{used_pct:.1f}%")
            if is_narrow:
                ctx_seg = pct_txt
            else:
                bar = fg(cc, _context_bar(used_pct, 6 if is_wide else 5))
                detail = ""
                cur_u = ctx.get("current_usage") if isinstance(ctx.get("current_usage"), dict) else None
                if is_wide and win_size > 0:
                    used_tok = 0
                    if cur_u:
                        used_tok = int(cur_u.get("input_tokens") or 0) + int(cur_u.get("cache_read_input_tokens") or 0) + int(cur_u.get("cache_creation_input_tokens") or 0)
                    if used_tok <= 0:
                        used_tok = round((used_pct / 100.0) * win_size)
                    detail += fg(OSAKA_MUTED, f"  {_fmt_tokens(used_tok)}/{_fmt_tokens(win_size)}")
                elif win_size > 0:
                    detail += fg(OSAKA_MUTED, f"/{_fmt_tokens(win_size)}")
                if is_wide and cur_u:
                    inp = int(cur_u.get("input_tokens") or 0)
                    cr = int(cur_u.get("cache_read_input_tokens") or 0)
                    if cr > 0 and (inp + cr) > 0:
                        detail += fg(OSAKA_DIM, f"  \u21BA {round(cr * 100 / (inp + cr))}%")
                ctx_seg = f"{bar} {pct_txt}{detail}"
        except Exception:
            pass

    # 6. Quota
    quota_seg = ""
    q = _pick_quota(j)
    if q is not None:
        q_pct, reset_s = q
        q_col = OSAKA_RED if q_pct < 20 else (OSAKA_ORANGE if q_pct < 50 else OSAKA_GREEN)
        lbl = f"\u23F1 {q_pct}% \u00B7 {_fmt_duration(reset_s)}" if (reset_s and not is_narrow) else f"\u23F1 {q_pct}%"
        quota_seg = fg_bold(q_col, lbl) if q_pct < 20 else fg(q_col, lbl)

    # 7. Activity
    subs = j.get("subagents") or []
    running_subs = sum(1 for s in subs if isinstance(s, dict) and s.get("status") == "running") if isinstance(subs, list) else 0
    task_count = int(j.get("task_count") or 0)
    pending_input = int(j.get("pending_input_count") or 0)
    artifact_count = int(j.get("artifact_count") or 0)
    act_parts = []
    if running_subs > 0:
        act_parts.append(fg(OSAKA_MAGENTA, f"\u2295 {running_subs}"))
    if task_count > 0:
        act_parts.append(fg(OSAKA_VIOLET, f"\u27F3 {task_count}"))
    if pending_input > 0:
        act_parts.append(fg_bold(OSAKA_YELLOW, f"\u00BB {pending_input}"))
    if is_wide and artifact_count > 0:
        act_parts.append(fg(OSAKA_BLUE, f"\u25C6 {artifact_count}"))
    act_seg = (" " if is_narrow else "  ").join(act_parts)

    # 8. Cost
    cost_seg = ""
    if not is_narrow:
        cost = j.get("cost") or {}
        if isinstance(cost, dict):
            usd = cost.get("total_usd") if cost.get("total_usd") is not None else cost.get("total_cost_usd")
            if usd is not None:
                try:
                    v = float(usd)
                    if v >= 0.005:
                        prefix = "~$" if cost.get("estimated") else "$"
                        cost_seg = fg(OSAKA_MAGENTA, f"{prefix}{v:.2f}")
                except Exception:
                    pass

    segs = [id_seg, repo_seg]
    for s in (ctx_seg, quota_seg, act_seg, cost_seg):
        if s:
            segs.append(s)

    sys.stdout.write(sep.join(segs) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        try:
            sys.stdout.write("agy\n")
            sys.stdout.flush()
        except Exception:
            pass
    sys.exit(0)
