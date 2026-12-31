#!/usr/bin/env python3
# Claude Code statusline — cross-platform fallback mirroring cc-statusline.rs.
# One crisp bottom line:
#   [✶ Model + atis] │ [Workspace  branch + git] │ [Context bar + tokens + cache] │ [5h/7d limits] │ [$cost]
import json
import os
import sys
import time


def _cache_dir():
    return os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp"


def _find_git_dir(start_dir):
    cur = start_dir
    while True:
        dot_git = os.path.join(cur, ".git")
        if os.path.isdir(dot_git):
            return cur, dot_git
        if os.path.isfile(dot_git):
            try:
                with open(dot_git, "r", encoding="utf-8", errors="replace") as f:
                    line = f.readline().strip()
                if line.lower().startswith("gitdir:"):
                    gd = line[7:].strip()
                    if not os.path.isabs(gd):
                        gd = os.path.normpath(os.path.join(cur, gd))
                    if os.path.isdir(gd):
                        return cur, gd
            except Exception:
                pass
            return "", ""
        parent = os.path.dirname(cur)
        if not parent or parent == cur:
            return "", ""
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


def _last_commit_secs(git_dir):
    """Time of the last commit made in this checkout, from the reflog."""
    try:
        with open(os.path.join(git_dir, "logs", "HEAD"), "r", encoding="utf-8", errors="replace") as f:
            for line in reversed(f.readlines()):
                meta, _, msg = line.partition("\t")
                if msg.startswith("commit"):
                    return int(meta.rsplit(" ", 2)[1])
    except Exception:
        pass
    return 0


def _work_started(prev, last_commit, top, changed, now):
    """When the uncommitted work started: the known start if no commit happened since, else the
    oldest changed file, but never before the last commit."""
    if prev and prev >= last_commit:
        return prev
    times = [t for t in (_stat_mtime_ns(os.path.join(top, f)) // 10**9 for f in changed[:200]) if t]
    return min(max(min(times, default=now), last_commit), now)


def _get_git_info(norm_cwd):
    empty = {
        "top": "", "branch": "", "detached": False, "op": "", "ahead": 0, "behind": 0,
        "staged": 0, "unstaged": 0, "untracked": 0, "conflicts": 0, "stashes": 0,
        "dirty_since": 0,
    }
    top, git_dir = _find_git_dir(norm_cwd)
    if not git_dir:
        return empty

    head_branch, detached = _read_head_branch(git_dir)
    op = _detect_git_op(git_dir)
    stashes = _count_stashes(git_dir)
    head_mt = _stat_mtime_ns(os.path.join(git_dir, "HEAD"))
    idx_mt = _stat_mtime_ns(os.path.join(git_dir, "index"))
    now = time.time()

    cpath = os.path.join(_cache_dir(), "cc-statusline-git.json")
    cache = {}
    try:
        with open(cpath, "r", encoding="utf-8") as f:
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
            "top": top,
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
            "dirty_since": int(entry.get("dirty_since", 0)),
        }

    branch = head_branch
    ahead = behind = staged = unstaged = untracked = conflicts = 0
    changed = []
    dirty_since = int(entry.get("dirty_since", 0)) if isinstance(entry, dict) else 0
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
                    # The path is the last field; a rename ("2 ") has one more field before it
                    # and its old path after a tab.
                    changed.append(line.split(" ", 9 if line[0] == "2" else 8)[-1].split("\t")[0])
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

    if ok:
        dirty_since = (
            _work_started(dirty_since, _last_commit_secs(git_dir), top, changed, int(now))
            if staged + unstaged + conflicts
            else 0
        )

    if ok or not isinstance(entry, dict):
        cache[key] = {
            "ts": now, "head_mt": head_mt, "idx_mt": idx_mt, "branch": branch,
            "ahead": ahead, "behind": behind, "staged": staged,
            "unstaged": unstaged, "untracked": untracked, "conflicts": conflicts,
            "dirty_since": dirty_since,
        }
        try:
            tmp = f"{cpath}.{os.getpid()}.tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(cache, f)
            os.replace(tmp, cpath)
        except Exception:
            pass

    return {
        "top": top, "branch": branch, "detached": detached, "op": op,
        "ahead": ahead, "behind": behind, "staged": staged,
        "unstaged": unstaged, "untracked": untracked, "conflicts": conflicts, "stashes": stashes,
        "dirty_since": dirty_since,
    }


def _read_atis(path):
    try:
        size = os.path.getsize(path)
    except OSError:
        return ""
    apath = os.path.join(_cache_dir(), "cc-statusline-atis.json")
    try:
        with open(apath, "r", encoding="utf-8") as f:
            cached = json.load(f) or {}
        if cached.get("path") == path and cached.get("size") == size:
            return cached.get("value") or ""
    except Exception:
        pass
    val = ""
    try:
        with open(path, "rb") as f:
            f.seek(max(0, size - 262144))
            tail = f.read().decode("utf-8", "replace")
        i = tail.rfind('"type":"atis-latch"')
        if i >= 0:
            end = tail.find("\n", i)
            line = tail[tail.rfind("\n", 0, i) + 1:end if end >= 0 else None]
            val = json.loads(line).get("atis") or ""
    except Exception:
        pass
    try:
        tmp = f"{apath}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"path": path, "size": size, "value": val}, f)
        os.replace(tmp, apath)
    except Exception:
        pass
    return val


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


def _fmt_countdown(secs):
    """Rounded down, so a countdown never promises more time than there is."""
    d, h, m = secs // 86400, secs % 86400 // 3600, secs % 3600 // 60
    return f"{d}d{h}h" if d else (f"{h}h{m:02d}m" if h else f"{m}m")


def _runs_out_in(pct, resets_in, window):
    """Seconds until the limit runs out at the average pace since the window opened, if that is
    well before the reset (a tenth of the window or more). None early in a window or at low use, where the average says little."""
    elapsed = window - resets_in
    if not 10 <= pct < 100 or elapsed < window // 10:
        return None
    left = int((100 - pct) * elapsed / pct)
    return left if left + window // 10 <= resets_in else None


def _context_bar(pct, width):
    clamped = max(0.0, min(100.0, float(pct)))
    units = clamped / 100.0 * width
    filled = int(units)
    frac = units - filled
    return "".join(
        "\u25A0" if (i < filled or (i == filled and frac >= 0.45 and filled < width)) else "\u25A1"
        for i in range(width)
    )


def _shorten_model(name):
    s = name[7:] if name.startswith("Claude ") else name
    idx = s.find(" (")
    return s[:idx] if idx >= 0 else s


def _format_workspace(cwd, base_dir):
    norm_cwd = os.path.normpath(cwd)
    leaf = os.path.basename(norm_cwd) or norm_cwd
    if base_dir:
        norm_base = os.path.normpath(base_dir)
        if norm_cwd.lower() != norm_base.lower():
            try:
                rel = os.path.relpath(norm_cwd, norm_base)
                if not rel.startswith(".."):
                    proj_name = os.path.basename(norm_base)
                    rel_s = rel.replace("\\", "/")
                    if proj_name and rel_s and rel_s != ".":
                        return f"{proj_name}/{rel_s}" if len(rel_s) <= 24 else f"{proj_name}/.../{leaf}"
            except Exception:
                pass
    return leaf


# Solarized Osaka Vivid 24-bit RGB palette (synced with cc-statusline.rs)
OSAKA_BORDER = (11, 70, 84)
OSAKA_MUTED = (123, 153, 162)
OSAKA_DIM = (88, 109, 116)
OSAKA_FG_BRIGHT = (244, 238, 218)
OSAKA_CYAN = (52, 197, 185)
OSAKA_BLUE = (90, 174, 250)
OSAKA_GREEN = (162, 187, 0)
OSAKA_GREEN_HI = (180, 225, 0)
OSAKA_YELLOW = (219, 165, 0)
OSAKA_ORANGE = (251, 114, 74)
OSAKA_RED = (255, 108, 106)
OSAKA_MAGENTA = (254, 103, 168)


def _cache_left(j, now):
    """(color, text) until the prompt cache expires, or None when unknown."""
    cache = j.get("prompt_cache")
    expires_at = cache.get("expires_at") if isinstance(cache, dict) else None
    if not isinstance(expires_at, (int, float)):
        return None
    if expires_at <= now:
        return OSAKA_MUTED, "cold"
    mins = -(-int(expires_at - now) // 60)
    return (OSAKA_YELLOW if mins <= 10 else OSAKA_GREEN), f"{mins}m"


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    try:
        j = json.loads(sys.stdin.read() or "{}")
        if not isinstance(j, dict):
            j = {}
    except Exception:
        j = {}

    def fg(c, s):
        return f"\x1b[38;2;{c[0]};{c[1]};{c[2]}m{s}\x1b[0m"

    def fg_bold(c, s):
        return f"\x1b[1;38;2;{c[0]};{c[1]};{c[2]}m{s}\x1b[0m"

    cols = int(j.get("terminal_width") or os.environ.get("COLUMNS") or 140)
    is_wide = cols >= 135
    is_narrow = cols < 100
    sep = f" {fg(OSAKA_BORDER, '\u2502')} " if is_narrow else f"  {fg(OSAKA_BORDER, '\u2502')}  "

    # 1. Identity: Claude ✶ fused with Model (+ atis)
    model = j.get("model") or {}
    raw_model = (model.get("display_name") or model.get("id") or "Claude") if isinstance(model, dict) else "Claude"
    model_label = _shorten_model(raw_model) if is_narrow else raw_model
    id_seg = f"{fg(OSAKA_ORANGE, '\u2736')} {fg_bold(OSAKA_FG_BRIGHT, model_label)}"

    transcript = j.get("transcript_path")
    if isinstance(transcript, str) and transcript:
        atis = _read_atis(transcript)
        if atis:
            id_seg += " " + fg_bold(OSAKA_RED, f"atis:{atis[:6]}")

    # 2. Workspace + Git
    ws = j.get("workspace") or {}
    cwd = (ws.get("current_dir") if isinstance(ws, dict) else None) or j.get("cwd") or os.getcwd()
    norm_cwd = os.path.normpath(cwd)
    git = _get_git_info(norm_cwd)
    base_dir = (ws.get("project_dir") if isinstance(ws, dict) else None) or git.get("top") or ""
    path_label = (os.path.basename(norm_cwd) or norm_cwd) if is_narrow else _format_workspace(norm_cwd, base_dir)
    repo_seg = fg(OSAKA_BLUE, path_label)

    if git.get("branch"):
        bdisp = f"@{git['branch']}" if git["detached"] else git["branch"]
        bcol = OSAKA_RED if (git["conflicts"] > 0 or git["op"]) else (OSAKA_YELLOW if git["detached"] else OSAKA_GREEN)
        # Uncommitted changes on the main branch: easy to commit there by mistake.
        on_main = git["branch"] in ("main", "master") and git["staged"] + git["unstaged"] + git["conflicts"] > 0
        repo_seg += (" " if is_narrow else "  ") + (fg_bold(OSAKA_RED, f"\uE0A0 {bdisp}") if on_main else fg(bcol, f"\uE0A0 {bdisp}"))
        if git["op"]:
            repo_seg += fg_bold(OSAKA_RED, f" !{git['op']}")
        if git["conflicts"] > 0:
            repo_seg += fg_bold(OSAKA_RED, f" !{git['conflicts']}")
        if git["unstaged"] > 0:
            repo_seg += fg(OSAKA_YELLOW, f" *{git['unstaged']}")
        if git["staged"] > 0:
            repo_seg += fg(OSAKA_GREEN_HI, f" +{git['staged']}")
        age = int(time.time()) - git["dirty_since"] if git["dirty_since"] else 0
        if not is_narrow and age >= 1800:
            repo_seg += fg(OSAKA_ORANGE if age >= 7200 else OSAKA_MUTED, f" \u00B7 {_fmt_duration(age)}")
        if not is_narrow and git["untracked"] > 0:
            repo_seg += fg(OSAKA_MUTED, f" ?{git['untracked']}")
        if not is_narrow:
            if git["ahead"] > 0:
                repo_seg += fg(OSAKA_GREEN, f" \u2191{git['ahead']}")
            if git["behind"] > 0:
                repo_seg += fg(OSAKA_RED, f" \u2193{git['behind']}")
            if is_wide and git["stashes"] > 0:
                repo_seg += fg(OSAKA_CYAN, f" \u2261{git['stashes']}")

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
                hit_shown = False
                if is_wide and cur_u:
                    inp = int(cur_u.get("input_tokens") or 0)
                    cr = int(cur_u.get("cache_read_input_tokens") or 0)
                    if cr > 0 and (inp + cr) > 0:
                        detail += fg(OSAKA_DIM, f"  \u21A9 {round(cr * 100 / (inp + cr))}%")
                        hit_shown = True
                left = _cache_left(j, int(time.time()))
                if left:
                    detail += fg(OSAKA_DIM, "\u00B7" if hit_shown else "  \u21A9 ") + fg(*left)
                ctx_seg = f"{bar} {pct_txt}{detail}"
        except Exception:
            pass

    # 4. Rate Limits
    rate_seg = ""
    rl = j.get("rate_limits")
    if isinstance(rl, dict):
        now = int(time.time())
        rparts = []
        for key, lbl, window in (("five_hour", "5h", 5 * 3600), ("seven_day", "7d", 7 * 86400)):
            b = rl.get(key)
            if isinstance(b, dict) and b.get("used_percentage") is not None:
                try:
                    pct_i = max(0, min(100, round(float(b["used_percentage"]))))
                    col = OSAKA_RED if pct_i >= 80 else (OSAKA_YELLOW if pct_i >= 50 else OSAKA_GREEN)
                    txt = f"{lbl} {pct_i}%"
                    forecast = ""
                    if not is_narrow and b.get("resets_at") is not None:
                        ra = round(float(b["resets_at"]))
                        if ra > now:
                            txt += f" \u25D4 {_fmt_duration(ra - now)}"
                            out = _runs_out_in(float(b["used_percentage"]), ra - now, window)
                            if out is not None:
                                forecast = fg_bold(OSAKA_RED, f" \u26A0 empty in {_fmt_countdown(out)}")
                    rparts.append((fg_bold(col, txt) if pct_i >= 80 else fg(col, txt)) + forecast)
                except Exception:
                    pass
        if rparts:
            rate_seg = (" " if is_narrow else sep).join(rparts)

    # 5. Cost
    cost_seg = ""
    if not is_narrow:
        cost = j.get("cost") or {}
        if isinstance(cost, dict):
            usd = cost.get("total_cost_usd") if cost.get("total_cost_usd") is not None else cost.get("total_usd")
            if usd is not None:
                try:
                    v = float(usd)
                    if v >= 0.005:
                        cost_seg = fg(OSAKA_MAGENTA, f"${v:.2f}")
                except Exception:
                    pass

    segs = [id_seg, repo_seg]
    for s in (ctx_seg, rate_seg, cost_seg):
        if s:
            segs.append(s)

    sys.stdout.write(sep.join(segs) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        try:
            sys.stdout.write("claude\n")
            sys.stdout.flush()
        except Exception:
            pass
    sys.exit(0)
