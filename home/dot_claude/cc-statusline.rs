// Native Claude Code statusline — zero-dependency single-file Rust renderer.
// `chezmoi apply` builds it (40-build-statuslines) when this file changes. Keep statusline.py, the
// fallback without a compiler, in step: tests/test_statusline.py checks both.
//
// One crisp bottom line:
//   [✻ Model effort ⚡ atis] │ [Workspace  branch + git PR] │ [Context: % of full window, tokens/window, ⇥ left before compact, ↺ cache hit·time to expiry] │ [5h/7d/$ limits, ↻ time to reset, "⚠ empty in" when one runs out well before its reset] │ [$cost +/-lines]

use std::collections::HashMap;
use std::env;
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[allow(dead_code)]
#[derive(Clone, Debug)]
enum JsonVal {
    Obj(HashMap<String, JsonVal>),
    Arr(Vec<JsonVal>),
    Str(String),
    Num(f64),
    Bool(bool),
    Null,
}

impl JsonVal {
    fn get(&self, key: &str) -> Option<&JsonVal> {
        match self {
            JsonVal::Obj(m) => m.get(key),
            _ => None,
        }
    }
    fn as_str(&self) -> Option<&str> {
        match self {
            JsonVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    fn as_f64(&self) -> Option<f64> {
        match self {
            JsonVal::Num(n) => Some(*n),
            JsonVal::Str(s) => s.parse::<f64>().ok(),
            _ => None,
        }
    }
    fn as_u64(&self) -> Option<u64> {
        self.as_f64()
            .filter(|n| n.is_finite() && *n >= 0.0)
            .map(|n| n.round() as u64)
    }
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Parser<'a> {
    fn skip_ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\r' | b'\n') {
            self.i += 1;
        }
    }
    fn parse_val(&mut self) -> Option<JsonVal> {
        self.skip_ws();
        if self.i >= self.b.len() {
            return None;
        }
        match self.b[self.i] {
            b'{' => self.parse_obj(),
            b'[' => self.parse_arr(),
            b'"' => self.parse_str().map(JsonVal::Str),
            b't' if self.b[self.i..].starts_with(b"true") => {
                self.i += 4;
                Some(JsonVal::Bool(true))
            }
            b'f' if self.b[self.i..].starts_with(b"false") => {
                self.i += 5;
                Some(JsonVal::Bool(false))
            }
            b'n' if self.b[self.i..].starts_with(b"null") => {
                self.i += 4;
                Some(JsonVal::Null)
            }
            b'-' | b'0'..=b'9' => self.parse_num().map(JsonVal::Num),
            _ => None,
        }
    }
    fn parse_obj(&mut self) -> Option<JsonVal> {
        self.i += 1;
        let mut map = HashMap::new();
        self.skip_ws();
        if self.i < self.b.len() && self.b[self.i] == b'}' {
            self.i += 1;
            return Some(JsonVal::Obj(map));
        }
        loop {
            self.skip_ws();
            let k = self.parse_str()?;
            self.skip_ws();
            if self.i >= self.b.len() || self.b[self.i] != b':' {
                return None;
            }
            self.i += 1;
            let v = self.parse_val()?;
            map.insert(k, v);
            self.skip_ws();
            if self.i >= self.b.len() {
                return None;
            }
            match self.b[self.i] {
                b',' => self.i += 1,
                b'}' => {
                    self.i += 1;
                    return Some(JsonVal::Obj(map));
                }
                _ => return None,
            }
        }
    }
    fn parse_arr(&mut self) -> Option<JsonVal> {
        self.i += 1;
        let mut vec = Vec::new();
        self.skip_ws();
        if self.i < self.b.len() && self.b[self.i] == b']' {
            self.i += 1;
            return Some(JsonVal::Arr(vec));
        }
        loop {
            let v = self.parse_val()?;
            vec.push(v);
            self.skip_ws();
            if self.i >= self.b.len() {
                return None;
            }
            match self.b[self.i] {
                b',' => self.i += 1,
                b']' => {
                    self.i += 1;
                    return Some(JsonVal::Arr(vec));
                }
                _ => return None,
            }
        }
    }
    fn parse_str(&mut self) -> Option<String> {
        if self.i >= self.b.len() || self.b[self.i] != b'"' {
            return None;
        }
        self.i += 1;
        let mut out = String::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if c == b'"' {
                self.i += 1;
                return Some(out);
            }
            if c == b'\\' {
                self.i += 1;
                if self.i >= self.b.len() {
                    return None;
                }
                match self.b[self.i] {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' if self.i + 4 < self.b.len() => {
                        let hex = std::str::from_utf8(&self.b[self.i + 1..self.i + 5]).ok()?;
                        if let Ok(cp) = u32::from_str_radix(hex, 16) {
                            if let Some(ch) = char::from_u32(cp) {
                                out.push(ch);
                            }
                        }
                        self.i += 4;
                    }
                    other => out.push(other as char),
                }
                self.i += 1;
            } else {
                let rest = std::str::from_utf8(&self.b[self.i..]).ok()?;
                let ch = rest.chars().next()?;
                out.push(ch);
                self.i += ch.len_utf8();
            }
        }
        None
    }
    fn parse_num(&mut self) -> Option<f64> {
        let start = self.i;
        while self.i < self.b.len()
            && matches!(self.b[self.i], b'-' | b'+' | b'0'..=b'9' | b'.' | b'e' | b'E')
        {
            self.i += 1;
        }
        std::str::from_utf8(&self.b[start..self.i]).ok()?.parse::<f64>().ok()
    }
}

// Solarized Osaka Vivid 24-bit RGB palette (synced with solarized-osaka.nvim & Claude/AGY themes)
type Rgb = (u8, u8, u8);
const OSAKA_BORDER: Rgb = (11, 70, 84);      // #0b4654
const OSAKA_MUTED: Rgb = (123, 153, 162);    // #7b99a2
const OSAKA_DIM: Rgb = (88, 109, 116);       // #586d74
const OSAKA_FG: Rgb = (182, 197, 198);       // #b6c5c6
const OSAKA_FG_BRIGHT: Rgb = (244, 238, 218);// #f4eeda (base2)
const OSAKA_CYAN: Rgb = (52, 197, 185);      // #34c5b9
const OSAKA_BLUE: Rgb = (90, 174, 250);      // #5aaefa
const OSAKA_GREEN: Rgb = (162, 187, 0);      // #a2bb00
const OSAKA_GREEN_HI: Rgb = (180, 225, 0);  // #b4e100
const OSAKA_YELLOW: Rgb = (219, 165, 0);     // #dba500
const OSAKA_ORANGE: Rgb = (251, 114, 74);    // #fb724a (Claude accent from solarized-osaka.json)
const OSAKA_RED: Rgb = (255, 108, 106);        // #ff6c6a
const OSAKA_MAGENTA: Rgb = (254, 103, 168);   // #fe67a8
const OSAKA_VIOLET: Rgb = (148, 152, 234);   // #9498ea

fn fg(c: Rgb, s: &str) -> String {
    format!("\x1b[38;2;{};{};{}m{}\x1b[0m", c.0, c.1, c.2, s)
}

fn fg_bold(c: Rgb, s: &str) -> String {
    format!("\x1b[1;38;2;{};{};{}m{}\x1b[0m", c.0, c.1, c.2, s)
}

fn cache_dir() -> PathBuf {
    // For tests, so they never touch the live cache.
    if let Some(dir) = env::var_os("CC_STATUSLINE_CACHE") {
        return PathBuf::from(dir);
    }
    let dev_cache = Path::new(r"D:\.cache");
    if dev_cache.is_dir() {
        return dev_cache.to_path_buf();
    }
    env::temp_dir()
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Default, Clone)]
struct GitInfo {
    top: Option<PathBuf>,
    branch: String,
    detached: bool,
    op_state: &'static str,
    ahead: usize,
    behind: usize,
    staged: usize,
    unstaged: usize,
    untracked: usize,
    conflicts: usize,
    stashes: usize,
    dirty_since: u64, // 0 = no uncommitted changes to tracked files
}

fn find_git_dir(start: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut cur = start.to_path_buf();
    loop {
        let dg = cur.join(".git");
        if dg.is_dir() {
            return Some((cur, dg));
        }
        if dg.is_file() {
            if let Ok(text) = fs::read_to_string(&dg) {
                if let Some(first) = text.lines().next() {
                    let trimmed = first.trim();
                    if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("gitdir:") {
                        let raw = trimmed[7..].trim();
                        let p = PathBuf::from(raw);
                        let resolved = if p.is_absolute() { p } else { cur.join(p) };
                        if resolved.is_dir() {
                            return Some((cur, resolved));
                        }
                    }
                }
            }
            return None;
        }
        if !cur.pop() {
            return None;
        }
    }
}

fn read_head_branch(git_dir: &Path) -> (String, bool) {
    let Ok(text) = fs::read_to_string(git_dir.join("HEAD")) else {
        return (String::new(), false);
    };
    let head = text.lines().next().unwrap_or("").trim();
    if let Some(b) = head.strip_prefix("ref: refs/heads/") {
        return (b.trim().to_string(), false);
    }
    if let Some(r) = head.strip_prefix("ref: ") {
        return (r.rsplit('/').next().unwrap_or("").trim().to_string(), false);
    }
    if head.len() >= 7 {
        return (head[..7].to_string(), true);
    }
    (String::new(), false)
}

fn detect_git_op(git_dir: &Path) -> &'static str {
    if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
        "REBASE"
    } else if git_dir.join("MERGE_HEAD").is_file() {
        "MERGE"
    } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
        "CHERRY"
    } else if git_dir.join("REVERT_HEAD").is_file() {
        "REVERT"
    } else if git_dir.join("BISECT_LOG").is_file() {
        "BISECT"
    } else {
        ""
    }
}

fn count_stashes(git_dir: &Path) -> usize {
    let base = if let Ok(common) = fs::read_to_string(git_dir.join("commondir")) {
        let rel = common.trim();
        if !rel.is_empty() {
            let p = PathBuf::from(rel);
            if p.is_absolute() { p } else { git_dir.join(p) }
        } else {
            git_dir.to_path_buf()
        }
    } else {
        git_dir.to_path_buf()
    };
    fs::read_to_string(base.join("logs").join("refs").join("stash"))
        .map(|s| s.lines().filter(|l| !l.trim().is_empty()).count())
        .unwrap_or(0)
}

fn mtime_nanos(p: &Path) -> u128 {
    fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

#[derive(Clone)]
struct CacheRow {
    ts: u64,
    head_mt: u128,
    idx_mt: u128,
    branch: String,
    ahead: usize,
    behind: usize,
    staged: usize,
    unstaged: usize,
    untracked: usize,
    conflicts: usize,
    dirty_since: u64,
}

// Time of the last commit made in this checkout, from the reflog: "... <mail> 1798704463 +0700\tcommit: ...".
fn last_commit_secs(git_dir: &Path) -> u64 {
    let Ok(raw) = fs::read(git_dir.join("logs").join("HEAD")) else {
        return 0;
    };
    String::from_utf8_lossy(&raw)
        .lines()
        .rev()
        .find_map(|l| {
            let (meta, msg) = l.split_once('\t')?;
            if !msg.starts_with("commit") {
                return None;
            }
            meta.rsplit(' ').nth(1)?.parse().ok()
        })
        .unwrap_or(0)
}

// When the uncommitted work started: the known start if no commit happened since, else the oldest
// changed file, but never before the last commit.
fn work_started(prev: u64, last_commit: u64, top: &Path, changed: &[String], now: u64) -> u64 {
    if prev > 0 && prev >= last_commit {
        return prev;
    }
    changed
        .iter()
        .take(200)
        .map(|f| (mtime_nanos(&top.join(f)) / 1_000_000_000) as u64)
        .filter(|t| *t > 0)
        .min()
        .unwrap_or(now)
        .max(last_commit)
        .min(now)
}

fn get_git_info(cwd: &Path) -> GitInfo {
    let Some((top, git_dir)) = find_git_dir(cwd) else {
        return GitInfo::default();
    };
    let (head_branch, detached) = read_head_branch(&git_dir);
    let op_state = detect_git_op(&git_dir);
    let stashes = count_stashes(&git_dir);
    let head_mt = mtime_nanos(&git_dir.join("HEAD"));
    let idx_mt = mtime_nanos(&git_dir.join("index"));
    let now = now_secs();
    let key = cwd.to_string_lossy().to_lowercase();

    let cpath = cache_dir().join("cc-statusline-git.tsv");
    let mut entries: HashMap<String, CacheRow> = HashMap::new();
    if let Ok(raw) = fs::read_to_string(&cpath) {
        for line in raw.lines() {
            let p: Vec<&str> = line.split('\t').collect();
            if p.len() == 12 {
                if let (Ok(ts), Ok(hmt), Ok(imt), Ok(ah), Ok(bh), Ok(st), Ok(un), Ok(ut), Ok(cf), Ok(ds)) = (
                    p[1].parse::<u64>(),
                    p[2].parse::<u128>(),
                    p[3].parse::<u128>(),
                    p[5].parse::<usize>(),
                    p[6].parse::<usize>(),
                    p[7].parse::<usize>(),
                    p[8].parse::<usize>(),
                    p[9].parse::<usize>(),
                    p[10].parse::<usize>(),
                    p[11].parse::<u64>(),
                ) {
                    entries.insert(
                        p[0].to_string(),
                        CacheRow {
                            ts,
                            head_mt: hmt,
                            idx_mt: imt,
                            branch: p[4].to_string(),
                            ahead: ah,
                            behind: bh,
                            staged: st,
                            unstaged: un,
                            untracked: ut,
                            conflicts: cf,
                            dirty_since: ds,
                        },
                    );
                }
            }
        }
    }

    if let Some(row) = entries.get(&key) {
        if row.head_mt == head_mt && row.idx_mt == idx_mt && now.saturating_sub(row.ts) < 15 {
            let branch = if !head_branch.is_empty() {
                head_branch
            } else {
                row.branch.clone()
            };
            return GitInfo {
                top: Some(top),
                branch,
                detached,
                op_state,
                ahead: row.ahead,
                behind: row.behind,
                staged: row.staged,
                unstaged: row.unstaged,
                untracked: row.untracked,
                conflicts: row.conflicts,
                stashes,
                dirty_since: row.dirty_since,
            };
        }
    }

    let mut branch = head_branch.clone();
    let mut ahead = 0usize;
    let mut behind = 0usize;
    let mut staged = 0usize;
    let mut unstaged = 0usize;
    let mut untracked = 0usize;
    let mut conflicts = 0usize;
    let mut changed: Vec<String> = Vec::new();
    let mut dirty_since = entries.get(&key).map_or(0, |r| r.dirty_since);
    let mut ok = false;

    let mut cmd = Command::new("git");
    cmd.args(["--no-optional-locks", "-C"])
        .arg(cwd)
        .args(["status", "--porcelain=v2", "--branch"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    if let Ok(mut child) = cmd.spawn() {
        let deadline = Instant::now() + Duration::from_millis(200);
        let mut exited_ok = false;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    exited_ok = status.success();
                    break;
                }
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(4));
                }
                Err(_) => break,
            }
        }
        if exited_ok {
            if let Some(mut out) = child.stdout.take() {
                let mut buf = String::new();
                if out.read_to_string(&mut buf).is_ok() {
                    ok = true;
                    for line in buf.lines() {
                        if let Some(b) = line.strip_prefix("# branch.head ") {
                            let bt = b.trim();
                            if !bt.is_empty() && bt != "(detached)" {
                                branch = bt.to_string();
                            }
                        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
                            let mut parts = ab.split_whitespace();
                            if let Some(a) = parts.next() {
                                ahead = a.trim_start_matches('+').parse::<usize>().unwrap_or(0);
                            }
                            if let Some(b) = parts.next() {
                                behind = b.trim_start_matches('-').parse::<usize>().unwrap_or(0);
                            }
                        } else if line.starts_with("1 ") || line.starts_with("2 ") {
                            if let Some(xy) = line.split(' ').nth(1) {
                                let xb = xy.as_bytes();
                                if xb.len() >= 2 {
                                    if xb[0] != b'.' {
                                        staged += 1;
                                    }
                                    if xb[1] != b'.' {
                                        unstaged += 1;
                                    }
                                }
                            }
                            // The path is the last field; a rename ("2 ") has one more field before it
                            // and its old path after a tab.
                            let skip = if line.starts_with("2 ") { 9 } else { 8 };
                            if let Some(path) = line.splitn(skip + 1, ' ').nth(skip) {
                                changed.push(path.split('\t').next().unwrap_or(path).to_string());
                            }
                        } else if line.starts_with("u ") {
                            conflicts += 1;
                        } else if line.starts_with("? ") {
                            untracked += 1;
                        }
                    }
                }
            }
        }
    }

    if ok {
        dirty_since = if staged + unstaged + conflicts == 0 {
            0
        } else {
            work_started(dirty_since, last_commit_secs(&git_dir), &top, &changed, now)
        };
    }

    if !ok {
        if let Some(row) = entries.get(&key) {
            ahead = row.ahead;
            behind = row.behind;
            staged = row.staged;
            unstaged = row.unstaged;
            untracked = row.untracked;
            conflicts = row.conflicts;
        }
    }

    if ok || !entries.contains_key(&key) {
        entries.insert(
            key,
            CacheRow {
                ts: now,
                head_mt,
                idx_mt,
                branch: branch.clone(),
                ahead,
                behind,
                staged,
                unstaged,
                untracked,
                conflicts,
                dirty_since,
            },
        );
        let mut lines = String::new();
        for (k, r) in entries.iter().take(40) {
            lines.push_str(&format!(
                "{k}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                r.ts, r.head_mt, r.idx_mt, r.branch, r.ahead, r.behind, r.staged, r.unstaged, r.untracked, r.conflicts, r.dirty_since
            ));
        }
        let tmp = cpath.with_extension(format!("{}.tmp", std::process::id()));
        if fs::write(&tmp, lines).is_ok() {
            let _ = fs::rename(&tmp, &cpath);
        }
    }

    GitInfo {
        top: Some(top),
        branch,
        detached,
        op_state,
        ahead,
        behind,
        staged,
        unstaged,
        untracked,
        conflicts,
        stashes,
        dirty_since,
    }
}

fn read_atis(transcript: &str) -> String {
    let p = Path::new(transcript);
    let Ok(meta) = fs::metadata(p) else {
        return String::new();
    };
    let size = meta.len();
    let apath = cache_dir().join("cc-statusline-atis.tsv");
    if let Ok(raw) = fs::read_to_string(&apath) {
        let parts: Vec<&str> = raw.trim_end_matches(['\r', '\n']).split('\t').collect();
        if parts.len() == 3 && parts[0] == transcript {
            if let Ok(cached_size) = parts[1].parse::<u64>() {
                if cached_size == size {
                    return parts[2].to_string();
                }
            }
        }
    }

    let mut val = String::new();
    if let Ok(mut f) = File::open(p) {
        let start = size.saturating_sub(262_144);
        if f.seek(SeekFrom::Start(start)).is_ok() {
            let mut buf = Vec::new();
            if f.read_to_end(&mut buf).is_ok() {
                let tail = String::from_utf8_lossy(&buf);
                if let Some(idx) = tail.rfind("\"type\":\"atis-latch\"") {
                    let line_start = tail[..idx].rfind('\n').map(|i| i + 1).unwrap_or(0);
                    let line_end = tail[idx..].find('\n').map(|i| idx + i).unwrap_or(tail.len());
                    let line = &tail[line_start..line_end];
                    let mut parser = Parser {
                        b: line.as_bytes(),
                        i: 0,
                    };
                    if let Some(obj) = parser.parse_val() {
                        if let Some(a) = obj.get("atis").and_then(JsonVal::as_str) {
                            val = a.to_string();
                        }
                    }
                }
            }
        }
    }
    let tmp = apath.with_extension(format!("{}.tmp", std::process::id()));
    if fs::write(&tmp, format!("{transcript}\t{size}\t{val}\n")).is_ok() {
        let _ = fs::rename(&tmp, &apath);
    }
    val
}

fn fmt_tokens(n: u64) -> String {
    if n >= 1_000_000 {
        let m = n as f64 / 1_000_000.0;
        if (m - m.round()).abs() < 0.05 {
            format!("{}M", m.round() as u64)
        } else {
            format!("{:.1}M", m)
        }
    } else if n >= 1_000 {
        let k = n as f64 / 1_000.0;
        if k >= 100.0 || (k - k.round()).abs() < 0.05 {
            format!("{}k", k.round() as u64)
        } else {
            format!("{:.1}k", k)
        }
    } else {
        format!("{}", n)
    }
}

fn fmt_duration_short(secs: u64) -> String {
    if secs < 60 {
        "<1m".to_string()
    } else if secs < 3600 {
        format!("{}m", (secs + 30) / 60)
    } else if secs < 86400 {
        format!("{}h", (secs + 1800) / 3600)
    } else {
        format!("{}d", (secs + 43200) / 86400)
    }
}

fn context_bar(pct: f64, width: usize) -> String {
    let clamped = pct.clamp(0.0, 100.0);
    let total_units = clamped / 100.0 * (width as f64);
    let filled = total_units.floor() as usize;
    let frac = total_units - (filled as f64);
    let mut s = String::with_capacity(width * 3);
    for i in 0..width {
        if i < filled || (i == filled && frac >= 0.45 && filled < width) {
            s.push('\u{25B0}');
        } else {
            s.push('\u{25B1}');
        }
    }
    s
}

fn shorten_model(name: &str) -> String {
    let s = name.strip_prefix("Claude ").unwrap_or(name);
    if let Some(idx) = s.find(" (") {
        s[..idx].to_string()
    } else {
        s.to_string()
    }
}

fn format_workspace_label(cwd_str: &str, base_dir: Option<&Path>) -> String {
    let cwd = Path::new(cwd_str);
    let leaf = cwd
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| cwd_str.to_string());

    if let Some(proj) = base_dir {
        if cwd != proj {
            if let Ok(rel) = cwd.strip_prefix(proj) {
                let proj_name = proj
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                if !proj_name.is_empty() && !rel_s.is_empty() {
                    if rel_s.len() <= 24 {
                        return format!("{}/{}", proj_name, rel_s);
                    }
                    return format!("{}/.../{}", proj_name, leaf);
                }
            }
        }
    }
    leaf
}

// Rounded down, so a countdown never promises more time than there is.
fn fmt_countdown(secs: u64) -> String {
    let (d, h, m) = (secs / 86400, secs % 86400 / 3600, secs % 3600 / 60);
    if d > 0 {
        format!("{}d{}h", d, h)
    } else if h > 0 {
        format!("{}h{:02}m", h, m)
    } else {
        format!("{}m", m)
    }
}

// Seconds until the limit runs out at the average pace since the window opened, if that is well before
// the reset (a tenth of the window or more: 30 min of 5h, 17h of 7d). Silent early in a window or at low
// use, where the average says little.
fn runs_out_in(pct: f64, resets_in: u64, window: u64) -> Option<u64> {
    let elapsed = window.checked_sub(resets_in)?;
    if !(10.0..100.0).contains(&pct) || elapsed < window / 10 {
        return None;
    }
    let left = ((100.0 - pct) * elapsed as f64 / pct) as u64;
    (left + window / 10 <= resets_in).then_some(left)
}

// window: the limit's length in seconds, 0 when unknown (no forecast).
fn fmt_rate_bucket(label: &str, bucket: &JsonVal, now: u64, show_reset: bool, window: u64) -> Option<String> {
    let pct = bucket.get("used_percentage").and_then(JsonVal::as_f64)?;
    let pct_i = pct.round().clamp(0.0, 100.0) as i64;
    let col = if pct_i >= 80 {
        OSAKA_RED
    } else if pct_i >= 50 {
        OSAKA_YELLOW
    } else {
        OSAKA_GREEN
    };
    let mut text = format!("{} {}%", label, pct_i);
    let mut forecast = String::new();
    if show_reset {
        if let Some(resets_at) = bucket.get("resets_at").and_then(JsonVal::as_u64) {
            if resets_at > now {
                text.push_str(&format!(" \u{21BB} {}", fmt_duration_short(resets_at - now)));
                if let Some(left) = runs_out_in(pct, resets_at - now, window) {
                    forecast = fg_bold(OSAKA_RED, &format!(" \u{26A0} empty in {}", fmt_countdown(left)));
                }
            }
        }
    }
    let text = if pct_i >= 80 { fg_bold(col, &text) } else { fg(col, &text) };
    Some(text + &forecast)
}

// Minutes until the prompt cache expires. The next message after that re-sends the whole chat uncached.
// Only moves while idle because settings.json gives statusLine a refreshInterval.
fn cache_left(root: &JsonVal, now: u64) -> Option<(Rgb, String)> {
    let expires_at = root.get("prompt_cache")?.get("expires_at").and_then(JsonVal::as_u64)?;
    if expires_at <= now {
        return Some((OSAKA_MUTED, "cold".to_string()));
    }
    let mins = (expires_at - now).div_ceil(60);
    Some((if mins <= 10 { OSAKA_YELLOW } else { OSAKA_GREEN }, format!("{}m", mins)))
}

fn main() {
    let mut raw = String::new();
    let _ = io::stdin().read_to_string(&mut raw);
    // Keep the last input, so a wrong figure can be checked against what Claude Code sent.
    if !raw.trim().is_empty() {
        let _ = fs::write(cache_dir().join("cc-statusline-last.json"), &raw);
    }
    let root = if raw.trim().is_empty() {
        JsonVal::Obj(HashMap::new())
    } else {
        let mut p = Parser {
            b: raw.as_bytes(),
            i: 0,
        };
        p.parse_val().unwrap_or_else(|| JsonVal::Obj(HashMap::new()))
    };

    let cols = root
        .get("terminal_width")
        .and_then(JsonVal::as_u64)
        .or_else(|| env::var("COLUMNS").ok().and_then(|s| s.parse::<u64>().ok()))
        .unwrap_or(140);
    let is_wide = cols >= 135;
    let is_narrow = cols < 100;
    let sep = if is_narrow {
        format!(" {} ", fg(OSAKA_BORDER, "\u{2502}"))
    } else {
        format!("  {}  ", fg(OSAKA_BORDER, "\u{2502}"))
    };

    // 1. Identity: Claude ✻ fused with Model (+ atis routing latch if present)
    let raw_model = root
        .get("model")
        .and_then(|m| {
            m.get("display_name")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| m.get("id").and_then(JsonVal::as_str).filter(|s| !s.is_empty()))
        })
        .unwrap_or("Claude");
    let model_label = if is_narrow {
        shorten_model(raw_model)
    } else {
        raw_model.to_string()
    };
    let mut id_seg = format!("{} {}", fg(OSAKA_ORANGE, "\u{273B}"), fg_bold(OSAKA_FG_BRIGHT, &model_label));
    if let Some(level) = root
        .get("effort")
        .and_then(|e| e.get("level"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
    {
        id_seg.push_str(&fg(OSAKA_MUTED, &format!(" {}", level)));
    }
    if matches!(root.get("fast_mode"), Some(JsonVal::Bool(true))) {
        id_seg.push_str(&fg(OSAKA_YELLOW, " \u{26A1}"));
    }

    if let Some(transcript) = root.get("transcript_path").and_then(JsonVal::as_str).filter(|s| !s.is_empty()) {
        let atis = read_atis(transcript);
        if !atis.is_empty() {
            let short_atis: String = atis.chars().take(6).collect();
            id_seg.push(' ');
            id_seg.push_str(&fg_bold(OSAKA_RED, &format!("atis:{}", short_atis)));
        }
    }

    // 2. Workspace + Git (paired)
    let cwd_str = root
        .get("workspace")
        .and_then(|w| w.get("current_dir"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| root.get("cwd").and_then(JsonVal::as_str).filter(|s| !s.is_empty()))
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            env::current_dir()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|_| ".".to_string())
        });
    let cwd = PathBuf::from(&cwd_str);
    let git = get_git_info(&cwd);

    let proj_path = root
        .get("workspace")
        .and_then(|w| w.get("project_dir"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let base_dir = proj_path.as_deref().or(git.top.as_deref());
    let path_label = if is_narrow {
        cwd.file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| cwd_str.clone())
    } else {
        format_workspace_label(&cwd_str, base_dir)
    };
    let mut repo_seg = fg(OSAKA_BLUE, &path_label);

    if !git.branch.is_empty() {
        let branch_disp = if git.detached {
            format!("@{}", git.branch)
        } else {
            git.branch.clone()
        };
        let branch_col = if git.conflicts > 0 || !git.op_state.is_empty() {
            OSAKA_RED
        } else if git.detached {
            OSAKA_YELLOW
        } else {
            OSAKA_GREEN
        };
        repo_seg.push_str(if is_narrow { " " } else { "  " });
        let branch_text = format!("\u{E0A0} {}", branch_disp);
        // Uncommitted changes on the main branch: easy to commit there by mistake.
        let on_main = matches!(git.branch.as_str(), "main" | "master") && git.staged + git.unstaged + git.conflicts > 0;
        repo_seg.push_str(&if on_main { fg_bold(OSAKA_RED, &branch_text) } else { fg(branch_col, &branch_text) });
        if !git.op_state.is_empty() {
            repo_seg.push_str(&fg_bold(OSAKA_RED, &format!(" !{}", git.op_state)));
        }
        if git.conflicts > 0 {
            repo_seg.push_str(&fg_bold(OSAKA_RED, &format!(" !{}", git.conflicts)));
        }
        if git.unstaged > 0 {
            repo_seg.push_str(&fg(OSAKA_YELLOW, &format!(" *{}", git.unstaged)));
        }
        if git.staged > 0 {
            repo_seg.push_str(&fg(OSAKA_GREEN_HI, &format!(" +{}", git.staged)));
        }
        if !is_narrow && git.dirty_since > 0 {
            let age = now_secs().saturating_sub(git.dirty_since);
            if age >= 1800 {
                let col = if age >= 7200 { OSAKA_ORANGE } else { OSAKA_MUTED };
                repo_seg.push_str(&fg(col, &format!(" \u{00B7} {}", fmt_duration_short(age))));
            }
        }
        if !is_narrow && git.untracked > 0 {
            repo_seg.push_str(&fg(OSAKA_MUTED, &format!(" ?{}", git.untracked)));
        }
        if !is_narrow {
            if git.ahead > 0 {
                repo_seg.push_str(&fg(OSAKA_GREEN, &format!(" \u{2191}{}", git.ahead)));
            }
            if git.behind > 0 {
                repo_seg.push_str(&fg(OSAKA_RED, &format!(" \u{2193}{}", git.behind)));
            }
            if is_wide && git.stashes > 0 {
                repo_seg.push_str(&fg(OSAKA_CYAN, &format!(" \u{2261}{}", git.stashes)));
            }
        }
    }
    if !is_narrow {
        if let Some(num) = root.get("pr").and_then(|p| p.get("number")).and_then(JsonVal::as_u64) {
            repo_seg.push_str(&fg(OSAKA_VIOLET, &format!(" PR#{}", num)));
        }
    }

    // 3. Context Window
    // Claude Code's used_percentage is total_input_tokens as a share of the AUTO-COMPACT window (since
    // v2.1.336), not of context_window_size. So the percentage is "how close to auto-compact", and the
    // token figures are shown against the full window, with the tokens left before compaction.
    let mut ctx_seg = String::new();
    if let Some(ctx) = root.get("context_window") {
        let win_size = ctx.get("context_window_size").and_then(JsonVal::as_u64).unwrap_or(0);
        let usage_sum = ctx.get("current_usage").and_then(|u| {
            let inp = u.get("input_tokens").and_then(JsonVal::as_u64).unwrap_or(0);
            let cr = u.get("cache_read_input_tokens").and_then(JsonVal::as_u64).unwrap_or(0);
            let cw = u.get("cache_creation_input_tokens").and_then(JsonVal::as_u64).unwrap_or(0);
            let sum = inp + cr + cw;
            if sum > 0 { Some((sum, cr)) } else { None }
        });
        let used_tok = ctx
            .get("total_input_tokens")
            .and_then(JsonVal::as_u64)
            .filter(|n| *n > 0)
            .or(usage_sum.map(|(s, _)| s))
            .unwrap_or(0);
        // compact_pct: Claude Code's own figure, share of the auto-compact window (drives the warning colour
        // and the "left before compact" count). fill_pct: share of the full window, consistent with the
        // tokens/window shown beside it; this is the number and bar the line shows.
        let compact_pct = ctx.get("used_percentage").and_then(JsonVal::as_f64);
        let fill_pct = if win_size > 0 && used_tok > 0 {
            Some(used_tok as f64 * 100.0 / win_size as f64)
        } else {
            compact_pct
        };
        if let Some(fill_pct) = fill_pct {
            let used_pct = compact_pct.unwrap_or(fill_pct);
            let cc = if used_pct >= 85.0 {
                OSAKA_RED
            } else if used_pct >= 65.0 {
                OSAKA_YELLOW
            } else {
                OSAKA_CYAN
            };
            let pct_str = format!("{}%", fill_pct.round().clamp(0.0, 100.0) as u64);
            let pct_text = if used_pct >= 85.0 { fg_bold(cc, &pct_str) } else { fg(cc, &pct_str) };
            if is_narrow {
                ctx_seg = pct_text;
            } else {
                let bar = fg(cc, &context_bar(fill_pct, if is_wide { 8 } else { 6 }));
                let mut detail = String::new();
                if used_tok > 0 && win_size > 0 {
                    detail.push_str(&fg(OSAKA_FG, &format!("  {}", fmt_tokens(used_tok))));
                    detail.push_str(&fg(OSAKA_DIM, &format!("/{}", fmt_tokens(win_size))));
                } else if win_size > 0 {
                    detail.push_str(&fg(OSAKA_DIM, &format!("  /{}", fmt_tokens(win_size))));
                }
                // Tokens left before auto-compact: the compact window is used_tok / (used_pct / 100).
                if is_wide && compact_pct.is_some() && used_tok > 0 && used_pct >= 1.0 {
                    let compact_at = (used_tok as f64 * 100.0 / used_pct).round() as u64;
                    let left = compact_at.saturating_sub(used_tok);
                    detail.push_str(&fg(cc, &format!("  \u{21E5} {}", fmt_tokens(left))));
                }
                let mut hit_shown = false;
                if is_wide {
                    // Cache hit = share of the prompt read from cache (reads + writes + fresh input).
                    let hit = root
                        .get("prompt_cache")
                        .and_then(|p| p.get("hit_ratio"))
                        .and_then(JsonVal::as_f64)
                        .map(|r| if r <= 1.0 { r * 100.0 } else { r })
                        .or_else(|| usage_sum.filter(|(s, _)| *s > 0).map(|(s, cr)| cr as f64 * 100.0 / s as f64));
                    if let Some(h) = hit.filter(|h| *h > 0.0) {
                        detail.push_str(&fg(OSAKA_DIM, &format!("  \u{21BA} {}%", h.round() as u64)));
                        hit_shown = true;
                    }
                }
                if let Some((col, left)) = cache_left(&root, now_secs()) {
                    detail.push_str(&fg(OSAKA_DIM, if hit_shown { "\u{00B7}" } else { "  \u{21BA} " }));
                    detail.push_str(&fg(col, &left));
                }
                ctx_seg = format!("{} {}{}", bar, pct_text, detail);
            }
        }
    }

    // 4. Rate Limits (replaces context-meter's 5h/7d limit stack)
    let mut rate_seg = String::new();
    if let Some(rl) = root.get("rate_limits") {
        let now = now_secs();
        let mut parts: Vec<String> = Vec::new();
        if let Some(b5) = rl.get("five_hour") {
            if let Some(s) = fmt_rate_bucket("5h", b5, now, !is_narrow, 5 * 3600) {
                parts.push(s);
            }
        }
        if let Some(b7) = rl.get("seven_day") {
            if let Some(s) = fmt_rate_bucket("7d", b7, now, !is_narrow, 7 * 86400) {
                parts.push(s);
            }
        }
        if let Some(sl) = rl.get("spend_limit") {
            if let Some(s) = fmt_rate_bucket("$", sl, now, !is_narrow, 0) {
                parts.push(s);
            }
        }
        if !parts.is_empty() {
            rate_seg = parts.join(if is_narrow { " " } else { &sep });
        }
    }

    // 5. Session: cost, lines changed
    let mut cost_seg = String::new();
    if !is_narrow {
        let cost = root.get("cost");
        let mut parts: Vec<String> = Vec::new();
        if let Some(usd) = cost
            .and_then(|c| c.get("total_cost_usd").or_else(|| c.get("total_usd")))
            .and_then(JsonVal::as_f64)
        {
            if usd >= 0.005 {
                parts.push(fg(OSAKA_MAGENTA, &format!("${:.2}", usd)));
            }
        }
        if is_wide {
            let add = cost.and_then(|c| c.get("total_lines_added")).and_then(JsonVal::as_u64).unwrap_or(0);
            let del = cost.and_then(|c| c.get("total_lines_removed")).and_then(JsonVal::as_u64).unwrap_or(0);
            if add > 0 || del > 0 {
                parts.push(format!("{} {}", fg(OSAKA_GREEN, &format!("+{}", add)), fg(OSAKA_RED, &format!("-{}", del))));
            }
        }
        cost_seg = parts.join("  ");
    }

    let mut segs = vec![id_seg, repo_seg];
    if !ctx_seg.is_empty() {
        segs.push(ctx_seg);
    }
    if !rate_seg.is_empty() {
        segs.push(rate_seg);
    }
    if !cost_seg.is_empty() {
        segs.push(cost_seg);
    }

    let out = segs.join(&sep);
    let mut stdout = io::stdout().lock();
    let _ = writeln!(stdout, "{}", out);
    let _ = stdout.flush();
}
