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


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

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

    def fg(code, s):
        return f"\x1b[38;5;{code}m{s}\x1b[0m"

    def fg_bold(code, s):
        return f"\x1b[1;38;5;{code}m{s}\x1b[0m"

    cols = int(j.get("terminal_width") or 120)
    is_wide = cols >= 135
    is_narrow = cols < 100
    sep = f" {fg(238, '\u2502')} "

    # 1. Identity & State: Gemini 4-point sparkle (✦) fused with Model + live state/mode badges
    model = j.get("model") or {}
    raw_model = (model.get("display_name") or model.get("id") or "Antigravity") if isinstance(model, dict) else "Antigravity"
    model_label = _shorten_model(raw_model) if is_narrow else raw_model
    effort = model.get("effort") if isinstance(model, dict) else None
    if effort and str(effort).lower() not in model_label.lower():
        model_label = f"{model_label} ({effort})"

    state = j.get("agent_state") or "idle"
    brand_icon = {
        "error": fg_bold(203, "\u2716 ERR"),
        "working": fg_bold(51, "\u2726"),
        "tool_use": fg_bold(177, "\u25B8"),
        "reviewing": fg_bold(220, "\u25C8"),
        "authenticating": fg(81, "\u25CC"),
        "initializing": fg(81, "\u25CC"),
    }.get(state, fg(75, "\u2726"))

    id_seg = ""
    if j.get("tool_confirmation_pending"):
        id_seg += fg_bold(220, "\u25B2 APPROVE") + " "
    id_seg += f"{brand_icon} {fg(255, model_label)}"

    vim = j.get("vim") or {}
    if isinstance(vim, dict) and vim.get("mode"):
        vm = {"NORMAL": ("N", 75), "INSERT": ("I", 114), "VISUAL": ("V", 177), "VISUAL LINE": ("VL", 177)}.get(vim["mode"])
        if vm:
            id_seg += " " + fg_bold(vm[1], vm[0])

    cmode = j.get("cycle_mode")
    if cmode == "plan":
        id_seg += " " + fg_bold(141, "PLAN")
    elif cmode == "auto":
        id_seg += " " + fg_bold(214, "AUTO")
    elif cmode == "accept-edits":
        id_seg += " " + fg(114, "EDIT")

    sandbox = j.get("sandbox") or {}
    if isinstance(sandbox, dict) and sandbox.get("enabled") is True:
        id_seg += " " + fg(114, "SBX")

    # 2. Workspace + Git (paired into a single cohesive repo group)
    ws = j.get("workspace") or {}
    cwd = (ws.get("current_dir") if isinstance(ws, dict) else None) or j.get("cwd") or os.getcwd()
    proj = ws.get("project_dir") if isinstance(ws, dict) else None
    norm_cwd = os.path.normpath(cwd)
    path_label = (os.path.basename(norm_cwd) or norm_cwd) if is_narrow else _format_workspace(norm_cwd, proj)
    repo_seg = fg(117, path_label)

    vcs = j.get("vcs") or {}
    vcs_type = vcs.get("type") if isinstance(vcs, dict) else None
    git = _get_git_info(norm_cwd) if vcs_type not in ("jj", "hg") else {"branch": ""}
    if git.get("branch"):
        bdisp = f"@{git['branch']}" if git["detached"] else git["branch"]
        bcol = 203 if (git["conflicts"] > 0 or git["op"]) else (214 if git["detached"] else 114)
        repo_seg += " " + fg(bcol, f"\uE0A0 {bdisp}")
        if git["op"]:
            repo_seg += fg_bold(203, f" !{git['op']}")
        if git["conflicts"] > 0:
            repo_seg += fg_bold(203, f" !{git['conflicts']}")
        if git["unstaged"] > 0:
            repo_seg += fg(214, f" *{git['unstaged']}")
        if git["staged"] > 0:
            repo_seg += fg(120, f" +{git['staged']}")
        if not is_narrow and git["untracked"] > 0:
            repo_seg += fg(245, f" ?{git['untracked']}")
        if not is_narrow:
            if git["ahead"] > 0:
                repo_seg += fg(114, f" \u2191{git['ahead']}")
            if git["behind"] > 0:
                repo_seg += fg(203, f" \u2193{git['behind']}")
            if is_wide and git["stashes"] > 0:
                repo_seg += fg(75, f" \u2261{git['stashes']}")
    elif isinstance(vcs, dict) and vcs.get("branch"):
        repo_seg += " " + fg(114, f"\uE0A0 {vcs['branch']}")
        if vcs.get("dirty"):
            repo_seg += fg(214, "*")

    # 3. Context Window
    ctx_seg = ""
    ctx = j.get("context_window") or {}
    if isinstance(ctx, dict) and ctx.get("used_percentage") is not None:
        try:
            used_pct = float(ctx["used_percentage"])
            win_size = int(ctx.get("context_window_size") or 0)
            cc = 203 if used_pct >= 85 else (214 if used_pct >= 65 else 114)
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
                    detail += fg(245, f" {_fmt_tokens(used_tok)}/{_fmt_tokens(win_size)}")
                elif win_size > 0:
                    detail += fg(245, f"/{_fmt_tokens(win_size)}")
                if is_wide and cur_u:
                    inp = int(cur_u.get("input_tokens") or 0)
                    cr = int(cur_u.get("cache_read_input_tokens") or 0)
                    if cr > 0 and (inp + cr) > 0:
                        detail += fg(244, f" \u21BA{round(cr * 100 / (inp + cr))}%")
                ctx_seg = f"{bar} {pct_txt}{detail}"
        except Exception:
            pass

    # 6. Quota
    quota_seg = ""
    q = _pick_quota(j)
    if q is not None:
        q_pct, reset_s = q
        q_col = 203 if q_pct < 20 else (214 if q_pct < 50 else 114)
        lbl = f"\u23F1 {q_pct}%\u00B7{_fmt_duration(reset_s)}" if (reset_s and not is_narrow) else f"\u23F1 {q_pct}%"
        quota_seg = fg_bold(q_col, lbl) if q_pct < 20 else fg(q_col, lbl)

    # 7. Activity
    subs = j.get("subagents") or []
    running_subs = sum(1 for s in subs if isinstance(s, dict) and s.get("status") == "running") if isinstance(subs, list) else 0
    task_count = int(j.get("task_count") or 0)
    pending_input = int(j.get("pending_input_count") or 0)
    artifact_count = int(j.get("artifact_count") or 0)
    act_parts = []
    if running_subs > 0:
        act_parts.append(fg(177, f"\u2295{running_subs}"))
    if task_count > 0:
        act_parts.append(fg(81, f"\u27F3{task_count}"))
    if pending_input > 0:
        act_parts.append(fg_bold(220, f"\u00BB{pending_input}"))
    if is_wide and artifact_count > 0:
        act_parts.append(fg(117, f"\u25C6{artifact_count}"))
    act_seg = " ".join(act_parts)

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
                        cost_seg = fg(213, f"{prefix}{v:.2f}")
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
