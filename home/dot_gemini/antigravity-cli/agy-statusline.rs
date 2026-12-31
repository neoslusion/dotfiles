// Native Antigravity (AGY) statusline, title, and safety-guard hook — zero-dependency single-file Rust.
// Themed to Solarized Osaka Vivid (24-bit TrueColor, matching solarized-osaka.nvim + solarized-osaka-vivid.json).
// Compile on Windows (Dev Drive D: recommended):
//   rustc -C opt-level=3 -C strip=symbols agy-statusline.rs -o D:\.local\bin\agy-statusline.exe
//
// Modes:
//   (default)      24-bit Solarized Osaka Vivid TUI statusline
//   --title        Single-line plain-text Windows Terminal tab title
//   --hook-guard   Sub-3ms PreToolUse safety guardrail for run_command
//   --hook-lint    PostToolUse fast ruff lint check on edited .py files
//
// Layout groups (Gemini/Antigravity native design):
//   [✦ Model + state/mode] │ [Workspace  branch + git] │ [Context bar + tokens + cache] │ [Quota·reset] │ [Activity] │ [Cost]

use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{self, Read, Write};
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
    fn as_obj(&self) -> Option<&HashMap<String, JsonVal>> {
        match self {
            JsonVal::Obj(m) => Some(m),
            _ => None,
        }
    }
    fn as_arr(&self) -> Option<&[JsonVal]> {
        match self {
            JsonVal::Arr(v) => Some(v.as_slice()),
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
    fn as_bool(&self) -> Option<bool> {
        match self {
            JsonVal::Bool(b) => Some(*b),
            _ => None,
        }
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

// Solarized Osaka Vivid 24-bit RGB palette (synced with solarized-osaka.nvim & solarized-osaka-vivid.json)
type Rgb = (u8, u8, u8);
const OSAKA_BORDER: Rgb = (11, 70, 84);      // #0b4654
const OSAKA_MUTED: Rgb = (123, 153, 162);    // #7b99a2
const OSAKA_DIM: Rgb = (88, 109, 116);       // #586d74
const OSAKA_FG_BRIGHT: Rgb = (244, 238, 218);// #f4eeda (base2)
const OSAKA_CYAN: Rgb = (52, 197, 185);      // #34c5b9
const OSAKA_BLUE: Rgb = (90, 174, 250);      // #5aaefa
const OSAKA_GREEN: Rgb = (162, 187, 0);      // #a2bb00
const OSAKA_GREEN_HI: Rgb = (180, 225, 0);  // #b4e100 (bright staged green)
const OSAKA_YELLOW: Rgb = (219, 165, 0);     // #dba500
const OSAKA_ORANGE: Rgb = (251, 114, 74);     // #fb724a
const OSAKA_RED: Rgb = (255, 108, 106);        // #ff6c6a
const OSAKA_MAGENTA: Rgb = (254, 103, 168);   // #fe67a8
const OSAKA_VIOLET: Rgb = (148, 152, 234);   // #9498ea

fn fg(c: Rgb, s: &str) -> String {
    format!("\x1b[38;2;{};{};{}m{}\x1b[0m", c.0, c.1, c.2, s)
}

fn fg_bold(c: Rgb, s: &str) -> String {
    format!("\x1b[1;38;2;{};{};{}m{}\x1b[0m", c.0, c.1, c.2, s)
}

fn render_title(root: &JsonVal) -> String {
    let tool_confirm = root
        .get("tool_confirmation_pending")
        .and_then(JsonVal::as_bool)
        .unwrap_or(false);
    let agent_state = root
        .get("agent_state")
        .and_then(JsonVal::as_str)
        .unwrap_or("idle");
    let cwd_str = root
        .get("workspace")
        .and_then(|w| w.get("current_dir"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| root.get("cwd").and_then(JsonVal::as_str).filter(|s| !s.is_empty()))
        .unwrap_or(".");
    let folder = Path::new(cwd_str)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| cwd_str.to_string());

    let branch = find_git_dir(Path::new(cwd_str))
        .map(|gd| read_head_branch(&gd).0)
        .filter(|b| !b.is_empty());

    let repo = match branch {
        Some(b) => format!("{} ({})", folder, b),
        None => folder,
    };

    if tool_confirm {
        return format!("\u{25B2} APPROVE \u{00B7} {}", repo);
    }
    match agent_state {
        "error" => format!("\u{2716} ERR \u{00B7} {}", repo),
        "working" => format!("\u{26A1} {} \u{00B7} Working", repo),
        "tool_use" => format!("\u{25B8} {} \u{00B7} Running tool", repo),
        "reviewing" => format!("\u{25C8} {} \u{00B7} Review", repo),
        "authenticating" | "initializing" => format!("\u{25CC} {} \u{00B7} Starting", repo),
        _ => format!("\u{2726} {} \u{00B7} AGY", repo),
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out
}

// Split a command line into simple commands (on ; & | newline and parentheses) of unquoted,
// lowercased words. Backslash is a path separator here, never an escape.
fn guard_split(cmd: &str) -> Vec<Vec<String>> {
    let mut segs: Vec<Vec<String>> = vec![Vec::new()];
    let mut word = String::new();
    let mut in_word = false;
    let mut quote: Option<char> = None;
    for ch in cmd.to_lowercase().chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                word.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            in_word = true;
            continue;
        }
        let ends_command = matches!(ch, ';' | '&' | '|' | '\n' | '(' | ')');
        if ends_command || ch.is_whitespace() || ch == '`' {
            if in_word {
                segs.last_mut().unwrap().push(std::mem::take(&mut word));
                in_word = false;
            }
            if ends_command {
                segs.push(Vec::new());
            }
            continue;
        }
        word.push(ch);
        in_word = true;
    }
    if in_word {
        segs.last_mut().unwrap().push(word);
    }
    segs
}

// A drive root, the filesystem root, a home folder or a top-level system folder.
fn guard_is_root(target: &str) -> bool {
    let t = target.replace('\\', "/");
    let t = t.trim_end_matches('*').trim_end_matches('/');
    if t.is_empty() {
        return target.starts_with('/') || target.starts_with('\\');
    }
    let b = t.as_bytes();
    if b.len() == 2 && ((b[1] == b':' && b[0].is_ascii_alphabetic()) || (b[0] == b'/' && b[1].is_ascii_alphabetic())) {
        return true;
    }
    const ROOTS: [&str; 16] = [
        "~", "$home", "${home}", "$env:home", "$env:userprofile", "%userprofile%", "/home", "/users", "/etc",
        "/usr", "/var", "/bin", "/lib", "/boot", "c:/users", "c:/windows",
    ];
    ROOTS.contains(&t)
        || ["/home/", "/users/", "c:/users/", "/c/users/"]
            .iter()
            .any(|p| t.strip_prefix(p).is_some_and(|rest| !rest.contains('/')))
}

// 0 = no opinion, 1 = ask, 2 = deny. The strictest command on the line wins.
fn guard_verdict(cmd: &str, depth: u8) -> (u8, &'static str) {
    guard_split(cmd)
        .iter()
        .map(|seg| guard_segment(seg, depth))
        .fold((0, ""), |best, v| if v.0 > best.0 { v } else { best })
}

fn guard_segment(words: &[String], depth: u8) -> (u8, &'static str) {
    let mut w: Vec<&str> = words.iter().map(String::as_str).collect();
    // Drop sudo and similar prefixes with their flags, and VAR=value settings.
    while let Some(first) = w.first().copied() {
        let drop = match first {
            "sudo" | "doas" | "command" | "env" | "nohup" | "time" | "exec" | "xargs" | "{" => 1,
            "-u" | "-g" => 2,
            _ if first.starts_with('-') => 1,
            _ if first.contains('=') && !first.contains('/') => 1,
            _ => break,
        };
        w.drain(..drop.min(w.len()));
    }
    let Some(first) = w.first().copied() else {
        return (0, "");
    };
    let base = first.rsplit(['/', '\\']).next().unwrap_or(first);
    let base = base.strip_suffix(".exe").or_else(|| base.strip_suffix(".com")).unwrap_or(base);
    let args = &w[1..];

    match base {
        "bash" | "sh" | "zsh" | "pwsh" | "powershell" | "cmd" | "wsl" if depth < 3 => {
            if let Some(i) = args.iter().position(|a| matches!(*a, "-c" | "-lc" | "-command" | "/c" | "/k")) {
                return guard_verdict(&args[i + 1..].join(" "), depth + 1);
            }
        }
        "rm" | "remove-item" | "ri" | "rd" | "rmdir" | "del" | "erase" => {
            let cmd_style = matches!(base, "rd" | "rmdir" | "del" | "erase");
            let is_flag = |a: &str| a.starts_with('-') || (cmd_style && a.len() == 2 && a.starts_with('/'));
            let recursive = args.iter().any(|a| {
                *a == "--recursive"
                    || a.starts_with("-rec")
                    || (cmd_style && *a == "/s")
                    || (a.len() > 1 && a.starts_with('-') && a.contains('r') && a[1..].chars().all(|c| "rfivd".contains(c)))
            });
            if recursive && args.iter().any(|a| !is_flag(a) && guard_is_root(a)) {
                return (2, "Blocked recursive delete of a drive root, home or system folder.");
            }
        }
        "format" | "format-volume" => {
            let drive = |a: &&str| a.len() == 2 && a.ends_with(':');
            if base == "format-volume" || args.iter().any(|a| drive(a)) {
                return (2, "Blocked drive format command.");
            }
        }
        "git" => return guard_git(args),
        _ => {}
    }
    (0, "")
}

fn guard_git(args: &[&str]) -> (u8, &'static str) {
    let mut i = 0;
    while i < args.len() && args[i].starts_with('-') {
        i += if args[i] == "-c" { 2 } else { 1 }; // -C <dir> and -c <key=value>, lowercased
    }
    let Some(sub) = args.get(i).copied() else {
        return (0, "");
    };
    let rest = &args[i + 1..];
    let short_has = |c: char| rest.iter().any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(c));

    if sub == "push" {
        let refs: Vec<&str> = rest.iter().filter(|a| !a.starts_with('-')).skip(1).copied().collect();
        let force = rest.contains(&"--force") || rest.contains(&"--mirror") || short_has('f');
        let mut unnamed = refs.is_empty();
        for r in &refs {
            let forced = force || r.starts_with('+');
            let dst = r.trim_start_matches('+').rsplit(':').next().unwrap_or("");
            let dst = dst.strip_prefix("refs/heads/").unwrap_or(dst);
            if forced && (dst == "main" || dst == "master") {
                return (2, "Blocked force-push to main/master (use --force-with-lease on a feature branch).");
            }
            unnamed |= dst == "head";
        }
        if force && unnamed {
            return (1, "Force-push without a named branch: it could rewrite main. Confirm?");
        }
    }
    let commit_skips = sub == "commit"
        && rest.iter().any(|a| a.len() > 1 && a.starts_with('-') && a.contains('n') && a[1..].chars().all(|c| "anmsqv".contains(c)));
    if rest.contains(&"--no-verify") || commit_skips {
        return (1, "Command skips git hooks (--no-verify). Confirm?");
    }
    if sub == "reset" && rest.contains(&"--hard") {
        return (1, "git reset --hard discards uncommitted work. Confirm?");
    }
    if sub == "clean" && (rest.contains(&"--force") || short_has('f')) && !rest.contains(&"--dry-run") && !short_has('n') {
        return (1, "git clean deletes untracked files permanently. Confirm?");
    }
    (0, "")
}

// A seatbelt against common accidents, not a sandbox. Keep in step with statusline.py;
// tests/test_agy_guard.py runs both against the same commands.
fn run_hook_guard(root: &JsonVal) -> String {
    let cmd = root
        .get("toolCall")
        .and_then(|tc| tc.get("args"))
        .and_then(|a| {
            a.get("CommandLine")
                .or_else(|| a.get("command"))
                .or_else(|| a.get("commandLine"))
        })
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let (level, reason) = guard_verdict(cmd, 0);
    let decision = match level {
        2 => "deny",
        1 => "ask",
        // No decision keeps Antigravity's normal permission checks; an explicit "allow" approves the command.
        _ => return "{}".to_string(),
    };
    format!("{{\"decision\":\"{}\",\"reason\":\"{}\"}}", decision, json_escape(reason))
}

fn find_ruff(file_path: &Path) -> PathBuf {
    let mut cur = file_path.parent();
    while let Some(dir) = cur {
        #[cfg(windows)]
        let cand = dir.join(".venv").join("Scripts").join("ruff.exe");
        #[cfg(not(windows))]
        let cand = dir.join(".venv").join("bin").join("ruff");
        if cand.is_file() {
            return cand;
        }
        cur = dir.parent();
    }
    PathBuf::from("ruff")
}

fn run_hook_lint(root: &JsonVal) -> String {
    if root.get("error").and_then(JsonVal::as_str).filter(|s| !s.is_empty()).is_some() {
        return "{}".to_string();
    }
    let path_str = root
        .get("toolCall")
        .and_then(|tc| tc.get("args"))
        .and_then(|a| a.get("Path").or_else(|| a.get("path")))
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let file_path = Path::new(path_str);
    if !path_str.to_ascii_lowercase().ends_with(".py") || !file_path.is_file() {
        return "{}".to_string();
    }

    let mut cmd = Command::new(find_ruff(file_path));
    cmd.args(["check", "--output-format=concise", "--no-fix", path_str])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);

    let Ok(mut child) = cmd.spawn() else {
        return "{}".to_string();
    };
    let deadline = Instant::now() + Duration::from_millis(3000);
    let status_ok = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return "{}".to_string();
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => return "{}".to_string(),
        }
    };
    if status_ok {
        return "{}".to_string();
    }
    let mut out = String::new();
    if let Some(mut s) = child.stdout.take() {
        let _ = s.read_to_string(&mut out);
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        return "{}".to_string();
    }
    let clipped: String = trimmed.lines().take(12).collect::<Vec<_>>().join("\n");
    let msg = format!(
        "File edit succeeded, but ruff reported lint issues in {}:\n{}",
        path_str, clipped
    );
    format!("{{\"overwriteResult\":\"{}\"}}", json_escape(&msg))
}

#[derive(Default, Clone)]
struct GitInfo {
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
}

fn find_git_dir(start: &Path) -> Option<PathBuf> {
    let mut cur = start.to_path_buf();
    loop {
        let dg = cur.join(".git");
        if dg.is_dir() {
            return Some(dg);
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
                            return Some(resolved);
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

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn cache_path() -> PathBuf {
    let dev_cache = Path::new(r"D:\.cache");
    if dev_cache.is_dir() {
        return dev_cache.join("agy-statusline-git-v2.tsv");
    }
    env::temp_dir().join("agy-statusline-git-v2.tsv")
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
}

fn get_git_info(cwd: &Path) -> GitInfo {
    let Some(git_dir) = find_git_dir(cwd) else {
        return GitInfo::default();
    };
    let (head_branch, detached) = read_head_branch(&git_dir);
    let op_state = detect_git_op(&git_dir);
    let stashes = count_stashes(&git_dir);
    let head_mt = mtime_nanos(&git_dir.join("HEAD"));
    let idx_mt = mtime_nanos(&git_dir.join("index"));
    let now = now_secs();
    let key = cwd.to_string_lossy().to_lowercase();

    let cpath = cache_path();
    let mut entries: HashMap<String, CacheRow> = HashMap::new();
    if let Ok(raw) = fs::read_to_string(&cpath) {
        for line in raw.lines() {
            let p: Vec<&str> = line.split('\t').collect();
            if p.len() == 11 {
                if let (Ok(ts), Ok(hmt), Ok(imt), Ok(ah), Ok(bh), Ok(st), Ok(un), Ok(ut), Ok(cf)) = (
                    p[1].parse::<u64>(),
                    p[2].parse::<u128>(),
                    p[3].parse::<u128>(),
                    p[5].parse::<usize>(),
                    p[6].parse::<usize>(),
                    p[7].parse::<usize>(),
                    p[8].parse::<usize>(),
                    p[9].parse::<usize>(),
                    p[10].parse::<usize>(),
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
            },
        );
        let mut lines = String::new();
        for (k, r) in entries.iter().take(40) {
            lines.push_str(&format!(
                "{k}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                r.ts, r.head_mt, r.idx_mt, r.branch, r.ahead, r.behind, r.staged, r.unstaged, r.untracked, r.conflicts
            ));
        }
        let tmp = cpath.with_extension(format!("{}.tmp", std::process::id()));
        if fs::write(&tmp, lines).is_ok() {
            let _ = fs::rename(&tmp, &cpath);
        }
    }

    GitInfo {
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
    }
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
    if let Some(rest) = name.strip_prefix("Gemini ") {
        let mut parts = rest.splitn(2, ' ');
        let first = parts.next().unwrap_or("");
        if let Some(tail) = parts.next() {
            if first.chars().all(|c| c.is_ascii_digit() || c == '.') {
                return tail.to_string();
            }
        }
        return rest.to_string();
    }
    name.to_string()
}

fn format_workspace_label(cwd_str: &str, project_dir: Option<&str>) -> String {
    let cwd = Path::new(cwd_str);
    let leaf = cwd
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| cwd_str.to_string());

    if let Some(proj_str) = project_dir.filter(|s| !s.is_empty()) {
        let proj = Path::new(proj_str);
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

fn pick_quota(root: &JsonVal) -> Option<(i64, Option<u64>)> {
    let quota = root.get("quota")?;
    if let Some(rem) = quota.get("remaining_fraction").and_then(JsonVal::as_f64) {
        let reset = quota.get("reset_in_seconds").and_then(JsonVal::as_u64);
        return Some(((rem * 100.0).round() as i64, reset));
    }
    let map = quota.as_obj()?;
    let mut best: Option<(f64, Option<u64>)> = None;
    for (_bucket_id, bucket) in map {
        if bucket.get("disabled").and_then(JsonVal::as_bool) == Some(true) {
            continue;
        }
        if let Some(rem) = bucket.get("remaining_fraction").and_then(JsonVal::as_f64) {
            let reset = bucket.get("reset_in_seconds").and_then(JsonVal::as_u64);
            match best {
                None => best = Some((rem, reset)),
                Some((cur_rem, cur_reset)) => {
                    let is_tighter = rem < cur_rem - 0.0001
                        || ((rem - cur_rem).abs() <= 0.0001
                            && reset.unwrap_or(u64::MAX) < cur_reset.unwrap_or(u64::MAX));
                    if is_tighter {
                        best = Some((rem, reset));
                    }
                }
            }
        }
    }
    best.map(|(rem, reset)| ((rem * 100.0).round() as i64, reset))
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let mode_title = args.iter().any(|a| a == "--title");
    let mode_guard = args.iter().any(|a| a == "--hook-guard");
    let mode_lint = args.iter().any(|a| a == "--hook-lint");

    let mut raw = String::new();
    let _ = io::stdin().read_to_string(&mut raw);
    let root = if raw.trim().is_empty() {
        JsonVal::Obj(HashMap::new())
    } else {
        let mut p = Parser {
            b: raw.as_bytes(),
            i: 0,
        };
        p.parse_val().unwrap_or_else(|| JsonVal::Obj(HashMap::new()))
    };

    if mode_title {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{}", render_title(&root));
        let _ = stdout.flush();
        return;
    }

    if mode_guard {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{}", run_hook_guard(&root));
        let _ = stdout.flush();
        return;
    }

    if mode_lint {
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{}", run_hook_lint(&root));
        let _ = stdout.flush();
        return;
    }

    let cols = root
        .get("terminal_width")
        .and_then(JsonVal::as_u64)
        .unwrap_or(120);
    let is_wide = cols >= 135;
    let is_narrow = cols < 100;

    let sep = if is_narrow {
        format!(" {} ", fg(OSAKA_BORDER, "\u{2502}"))
    } else {
        format!("  {}  ", fg(OSAKA_BORDER, "\u{2502}"))
    };

    // 1. Identity & State: Gemini 4-point sparkle (✦) fused with Model + live state/mode badges
    let tool_confirm = root
        .get("tool_confirmation_pending")
        .and_then(JsonVal::as_bool)
        .unwrap_or(false);
    let agent_state = root
        .get("agent_state")
        .and_then(JsonVal::as_str)
        .unwrap_or("idle");

    let raw_model = root
        .get("model")
        .and_then(|m| {
            m.get("display_name")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| m.get("id").and_then(JsonVal::as_str).filter(|s| !s.is_empty()))
        })
        .unwrap_or("Antigravity");
    let effort = root
        .get("model")
        .and_then(|m| m.get("effort"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty());

    let mut model_label = if is_narrow {
        shorten_model(raw_model)
    } else {
        raw_model.to_string()
    };
    if let Some(ef) = effort {
        if !model_label.to_ascii_lowercase().contains(&ef.to_ascii_lowercase()) {
            model_label.push_str(&format!(" ({})", ef));
        }
    }

    let brand_icon = match agent_state {
        "error" => fg_bold(OSAKA_RED, "\u{2716} ERR"),
        "working" => fg_bold(OSAKA_CYAN, "\u{2726}"),
        "tool_use" => fg_bold(OSAKA_MAGENTA, "\u{25B8}"),
        "reviewing" => fg_bold(OSAKA_YELLOW, "\u{25C8}"),
        "authenticating" | "initializing" => fg(OSAKA_BLUE, "\u{25CC}"),
        _ => fg(OSAKA_CYAN, "\u{2726}"), // Solarized Osaka cyan sparkle
    };

    let mut id_seg = String::new();
    if tool_confirm {
        id_seg.push_str(&fg_bold(OSAKA_YELLOW, "\u{25B2} APPROVE"));
        id_seg.push_str("  ");
    }
    id_seg.push_str(&brand_icon);
    id_seg.push(' ');
    id_seg.push_str(&fg(OSAKA_FG_BRIGHT, &model_label));

    let mut badges: Vec<String> = Vec::new();
    if let Some(vmode) = root
        .get("vim")
        .and_then(|v| v.get("mode"))
        .and_then(JsonVal::as_str)
    {
        let (tag, col) = match vmode {
            "NORMAL" => ("N", OSAKA_BLUE),
            "INSERT" => ("I", OSAKA_GREEN),
            "VISUAL" => ("V", OSAKA_MAGENTA),
            "VISUAL LINE" => ("VL", OSAKA_MAGENTA),
            _ => ("", OSAKA_MUTED),
        };
        if !tag.is_empty() {
            badges.push(fg_bold(col, tag));
        }
    }

    if let Some(cmode) = root.get("cycle_mode").and_then(JsonVal::as_str) {
        let badge = match cmode {
            "plan" => Some(fg_bold(OSAKA_VIOLET, "PLAN")),
            "auto" => Some(fg_bold(OSAKA_YELLOW, "AUTO")),
            "accept-edits" => Some(fg(OSAKA_GREEN, "EDIT")),
            _ => None,
        };
        if let Some(b) = badge {
            badges.push(b);
        }
    }

    if root
        .get("sandbox")
        .and_then(|s| s.get("enabled"))
        .and_then(JsonVal::as_bool)
        == Some(true)
    {
        badges.push(fg(OSAKA_GREEN, "SBX"));
    }
    if !badges.is_empty() {
        id_seg.push_str(if is_narrow { " " } else { "  " });
        id_seg.push_str(&badges.join(" "));
    }

    // 2. Workspace + Git (paired into a single cohesive repo group)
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
    let proj_str = root
        .get("workspace")
        .and_then(|w| w.get("project_dir"))
        .and_then(JsonVal::as_str);
    let path_label = if is_narrow {
        Path::new(&cwd_str)
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| cwd_str.clone())
    } else {
        format_workspace_label(&cwd_str, proj_str)
    };
    let mut repo_seg = fg(OSAKA_BLUE, &path_label);

    let cwd = PathBuf::from(&cwd_str);
    let vcs_type = root
        .get("vcs")
        .and_then(|v| v.get("type"))
        .and_then(JsonVal::as_str);
    let git = if matches!(vcs_type, Some("jj") | Some("hg")) {
        GitInfo::default()
    } else {
        get_git_info(&cwd)
    };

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
        repo_seg.push_str(&fg(branch_col, &format!("\u{E0A0} {}", branch_disp)));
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
    } else if let Some(vbranch) = root
        .get("vcs")
        .and_then(|v| v.get("branch"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
    {
        let dirty = root
            .get("vcs")
            .and_then(|v| v.get("dirty"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false);
        repo_seg.push_str(if is_narrow { " " } else { "  " });
        repo_seg.push_str(&fg(OSAKA_GREEN, &format!("\u{E0A0} {}", vbranch)));
        if dirty {
            repo_seg.push_str(&fg(OSAKA_YELLOW, "*"));
        }
    }

    // 3. Context Window (visual bar + % + tokens + cache hit ratio)
    let mut ctx_seg = String::new();
    if let Some(ctx) = root.get("context_window") {
        if let Some(used_pct) = ctx.get("used_percentage").and_then(JsonVal::as_f64) {
            let win_size = ctx.get("context_window_size").and_then(JsonVal::as_u64).unwrap_or(0);
            let cc = if used_pct >= 85.0 {
                OSAKA_RED
            } else if used_pct >= 65.0 {
                OSAKA_YELLOW
            } else {
                OSAKA_CYAN
            };
            let pct_text = if used_pct >= 85.0 {
                fg_bold(cc, &format!("{:.1}%", used_pct))
            } else {
                fg(cc, &format!("{:.1}%", used_pct))
            };

            if is_narrow {
                ctx_seg = pct_text;
            } else {
                let bar_w = if is_wide { 6 } else { 5 };
                let bar = fg(cc, &context_bar(used_pct, bar_w));
                let mut detail = String::new();
                if is_wide && win_size > 0 {
                    let used_tok = ctx
                        .get("current_usage")
                        .and_then(|u| {
                            let inp = u.get("input_tokens").and_then(JsonVal::as_u64).unwrap_or(0);
                            let cr = u
                                .get("cache_read_input_tokens")
                                .and_then(JsonVal::as_u64)
                                .unwrap_or(0);
                            let cc_tok = u
                                .get("cache_creation_input_tokens")
                                .and_then(JsonVal::as_u64)
                                .unwrap_or(0);
                            let sum = inp + cr + cc_tok;
                            if sum > 0 { Some(sum) } else { None }
                        })
                        .unwrap_or_else(|| ((used_pct / 100.0) * (win_size as f64)).round() as u64);
                    detail.push_str(&fg(
                        OSAKA_MUTED,
                        &format!("  {}/{}", fmt_tokens(used_tok), fmt_tokens(win_size)),
                    ));
                } else if win_size > 0 {
                    detail.push_str(&fg(OSAKA_MUTED, &format!("/{}", fmt_tokens(win_size))));
                }
                if is_wide {
                    if let Some(u) = ctx.get("current_usage") {
                        let inp = u.get("input_tokens").and_then(JsonVal::as_u64).unwrap_or(0);
                        let cr = u
                            .get("cache_read_input_tokens")
                            .and_then(JsonVal::as_u64)
                            .unwrap_or(0);
                        let total_in = inp + cr;
                        if cr > 0 && total_in > 0 {
                            let hit = ((cr as f64 / total_in as f64) * 100.0).round() as u64;
                            detail.push_str(&fg(OSAKA_DIM, &format!("  \u{21BA} {}%", hit)));
                        }
                    }
                }
                ctx_seg = format!("{} {}{}", bar, pct_text, detail);
            }
        }
    }

    // 4. Quota (bucket map + reset countdown)
    let mut quota_seg = String::new();
    if let Some((q_pct, reset_secs)) = pick_quota(&root) {
        let q_col = if q_pct < 20 {
            OSAKA_RED
        } else if q_pct < 50 {
            OSAKA_ORANGE
        } else {
            OSAKA_GREEN
        };
        let label = match (reset_secs, is_narrow) {
            (Some(s), false) if s > 0 => format!("\u{23F1} {}% \u{00B7} {}", q_pct, fmt_duration_short(s)),
            _ => format!("\u{23F1} {}%", q_pct),
        };
        quota_seg = if q_pct < 20 {
            fg_bold(q_col, &label)
        } else {
            fg(q_col, &label)
        };
    }

    // 5. Activity (subagents, tasks, queued input, artifacts — omitted when 0)
    let running_subs = root
        .get("subagents")
        .and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .filter(|s| s.get("status").and_then(JsonVal::as_str) == Some("running"))
                .count()
        })
        .unwrap_or(0);
    let task_count = root.get("task_count").and_then(JsonVal::as_u64).unwrap_or(0);
    let pending_input = root
        .get("pending_input_count")
        .and_then(JsonVal::as_u64)
        .unwrap_or(0);
    let artifact_count = root
        .get("artifact_count")
        .and_then(JsonVal::as_u64)
        .unwrap_or(0);

    let mut act_parts: Vec<String> = Vec::new();
    if running_subs > 0 {
        act_parts.push(fg(OSAKA_MAGENTA, &format!("\u{2295} {}", running_subs)));
    }
    if task_count > 0 {
        act_parts.push(fg(OSAKA_VIOLET, &format!("\u{27F3} {}", task_count)));
    }
    if pending_input > 0 {
        act_parts.push(fg_bold(OSAKA_YELLOW, &format!("\u{00BB} {}", pending_input)));
    }
    if is_wide && artifact_count > 0 {
        act_parts.push(fg(OSAKA_BLUE, &format!("\u{25C6} {}", artifact_count)));
    }
    let act_seg = act_parts.join(if is_narrow { " " } else { "  " });

    // 6. Cost
    let mut cost_seg = String::new();
    if !is_narrow {
        if let Some(cost) = root.get("cost") {
            let usd = cost
                .get("total_usd")
                .and_then(JsonVal::as_f64)
                .or_else(|| cost.get("total_cost_usd").and_then(JsonVal::as_f64));
            if let Some(v) = usd {
                if v >= 0.005 {
                    let est = cost.get("estimated").and_then(JsonVal::as_bool).unwrap_or(false);
                    let prefix = if est { "~$" } else { "$" };
                    cost_seg = fg(OSAKA_MAGENTA, &format!("{}{:.2}", prefix, v));
                }
            }
        }
    }

    let mut segs = vec![id_seg, repo_seg];
    if !ctx_seg.is_empty() {
        segs.push(ctx_seg);
    }
    if !quota_seg.is_empty() {
        segs.push(quota_seg);
    }
    if !act_seg.is_empty() {
        segs.push(act_seg);
    }
    if !cost_seg.is_empty() {
        segs.push(cost_seg);
    }

    let out = segs.join(&sep);
    let mut stdout = io::stdout().lock();
    let _ = writeln!(stdout, "{}", out);
    let _ = stdout.flush();
}
