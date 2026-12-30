# Dotfiles PowerShell profile — thin parity layer with ~/.config/zsh/core.zsh.
# Dot-sourced from $PROFILE; chezmoi's windows-setup script adds that one line.
# Boring by default: prompt, history, navigation, and the same modern-CLI
# aliases as the zsh side. No auto-mux — herdr covers multiplexing.

# --- Machine-local secrets (parity with core.zsh sourcing ~/.secrets/env.sh) ---
$dotfilesSecretsEnv = "$HOME\.secrets\env.ps1"
if ([IO.File]::Exists($dotfilesSecretsEnv)) { . $dotfilesSecretsEnv }

# --- Local module path (OneDrive escape) ---
# Known Folder Move points Documents into OneDrive. Do not put the
# OneDrive module directory on PSModulePath: module discovery then pays
# the sync/filter-driver cost on every interactive startup.
$dotfilesModules = "$HOME\.psmodules"
$dotfilesOneDriveModules = [IO.Path]::Combine([Environment]::GetFolderPath('MyDocuments'), 'PowerShell\Modules')
if ([IO.Directory]::Exists($dotfilesModules) -and ($env:PSModulePath -notlike "*$dotfilesModules*")) {
    $env:PSModulePath = $dotfilesModules + [IO.Path]::PathSeparator + $env:PSModulePath
}
if ($env:PSModulePath) {
    $env:PSModulePath = (@(foreach ($modulePath in $env:PSModulePath -split ';') {
        if ($modulePath -and $modulePath -ne $dotfilesOneDriveModules) { $modulePath }
    })) -join ';'
}

# --- Local bin dir ---
# Claude Code's native installer puts claude.exe here (the claude launcher
# below resolves it from PATH). Prepended per-session so it wins over anything
# machine-wide; mirrors ~\.local\bin on the Linux side.
$dotfilesLocalBin = "$HOME\.local\bin"
if ([IO.Directory]::Exists($dotfilesLocalBin) -and ($env:Path -notlike "*$dotfilesLocalBin*")) {
    $env:Path = "$dotfilesLocalBin;" + $env:Path
}

# Bypass Scoop's .exe shims for frequently spawned CLIs (and tools invoked by
# Neovim such as git, rg, fd, and win32yank). Each shim adds an extra Windows
# CreateProcess that endpoint security inspects. Scoop updates preserve the
# `current` junctions; missing apps silently fall back to scoop\shims.
$dotfilesScoopApps = "$HOME\scoop\apps"
if ([IO.Directory]::Exists($dotfilesScoopApps)) {
    $dotfilesDirectBins = [System.Collections.Generic.List[string]]::new()
    foreach ($entry in @(
        @('pwsh\current',          'pwsh.exe'),
        @('git\current\cmd',       'git.exe'),
        @('eza\current',           'eza.exe'),
        @('bat\current',           'bat.exe'),
        @('ripgrep\current',       'rg.exe'),
        @('fd\current',            'fd.exe'),
        @('fzf\current',           'fzf.exe'),
        @('zoxide\current',        'zoxide.exe'),
        @('neovim\current\bin',    'nvim.exe'),
        @('lazygit\current',       'lazygit.exe'),
        @('rtk\current',           'rtk.exe'),
        @('delta\current',         'delta.exe'),
        @('gh\current\bin',        'gh.exe'),
        @('jq\current',            'jq.exe'),
        @('yazi\current',          'yazi.exe'),
        @('chezmoi\current',       'chezmoi.exe'),
        @('uv\current',            'uv.exe'),
        @('win32yank\current',     'win32yank.exe'),
        @('tree-sitter\current',   'tree-sitter.exe'),
        @('atuin\current',         'atuin.exe'),
        @('everything-cli\current','es.exe')
    )) {
        $dir = "$dotfilesScoopApps\$($entry[0])"
        if ([IO.File]::Exists("$dir\$($entry[1])") -and ($env:Path -notlike "*$dir*")) {
            $dotfilesDirectBins.Add($dir)
        }
    }
    if ($dotfilesDirectBins.Count -gt 0) {
        $env:Path = ($dotfilesDirectBins -join ';') + ';' + $env:Path
    }
}

# Cache command lookups: the profile probes the same tools repeatedly, and
# PATH resolution on this Windows host is not free. One batched probe keeps
# startup work proportional to the profile, not to the number of call sites.
$dotfilesCommandCache = @{}
$dotfilesToolNames = @('bat', 'eza', 'git', 'lazygit', 'nvim', 'zoxide')
foreach ($toolName in $dotfilesToolNames) { $dotfilesCommandCache[$toolName] = $null }
# Restrict to applications: missing optional tools must not trigger module
# auto-discovery. ApplicationInfo.Name includes .exe, unlike our lookup keys.
foreach ($found in @(Get-Command -Name $dotfilesToolNames -CommandType Application -ErrorAction SilentlyContinue)) {
    $toolName = [IO.Path]::GetFileNameWithoutExtension($found.Name)
    if (-not $dotfilesCommandCache[$toolName]) {
        $dotfilesCommandCache[$toolName] = $found
    }
}
function Get-DotfilesCommand {
    param([string]$Name)

    return $dotfilesCommandCache[$Name]
}

$dotfilesZoxideCommand = Get-DotfilesCommand 'zoxide'
if ($dotfilesZoxideCommand) {
    $dotfilesZoxideBin = [IO.Path]::GetDirectoryName($dotfilesZoxideCommand.Source)
    if ([IO.Directory]::Exists($dotfilesZoxideBin) -and
        ($env:Path -notlike "*$dotfilesZoxideBin*")) {
        $env:Path = "$dotfilesZoxideBin;" + $env:Path
    }
}

# --- PSReadLine (zsh-vi-mode + history ListView prediction) ---
# History prediction runs in-process on a background thread (0 .exe spawns),
# so it adds no process-hook latency while showing matching commands below.
# Press F2 to toggle between ListView and InlineView.
$dotfilesInteractive = -not [Console]::IsOutputRedirected
$script:dotfilesViMode = 'Insert'
$script:dotfilesInViToggle = $false
if ($dotfilesInteractive) {
    try {
        $psrlOptions = @{
            EditMode            = 'Vi'
            PredictionSource    = 'History'
            PredictionViewStyle = 'ListView'
            BellStyle           = 'None'
            ViModeIndicator     = 'Script'
            ViModeChangeHandler = {
                param($mode)
                $script:dotfilesViMode = $mode.ToString()
                $script:dotfilesInViToggle = $true
                [Microsoft.PowerShell.PSConsoleReadLine]::InvokePrompt()
            }
        }
        Set-PSReadLineOption @psrlOptions
    } catch { }
}

# --- fzf keybindings (Ctrl+R history, Ctrl+T files, Alt+C fuzzy-cd) ---
# Importing PSFzf costs ~300 ms — defer to the first chord press. Ctrl+R
# searches native PSReadLine history via fzf instead of Atuin's per-command
# hooks (which spawn atuin.exe twice on every Enter).
if ($dotfilesInteractive) {
    try {
        $dotfilesPsFzfChords = @{
            'Ctrl+r' = 'Invoke-FzfPsReadlineHandlerHistory'
            'Ctrl+t' = 'Invoke-FzfPsReadlineHandlerProvider'
            'Alt+c'  = 'Invoke-FzfPsReadlineHandlerSetLocation'
        }
        foreach ($entry in $dotfilesPsFzfChords.GetEnumerator()) {
            $handlerName = $entry.Value
            Set-PSReadLineKeyHandler -Key $entry.Key -BriefDescription 'PSFzf (lazy)' -ScriptBlock {
                Import-Module PSFzf -ErrorAction SilentlyContinue
                if (Get-Command Set-PsFzfOption -ErrorAction SilentlyContinue) {
                    Set-PsFzfOption -PSReadlineChordReverseHistory 'Ctrl+r' -PSReadlineChordProvider 'Ctrl+t' -PSReadlineChordSetLocation 'Alt+c'
                    if (Get-Command $handlerName -ErrorAction SilentlyContinue) { & $handlerName }
                }
            }.GetNewClosure()
        }
    } catch { }
}

# --- Modern replacements (parity with core.zsh) ---
if (Get-DotfilesCommand 'bat') {
    function cat { bat -p --paging=never @args }
}

if (Get-DotfilesCommand 'eza') {
    Remove-Item Alias:ls -Force -ErrorAction SilentlyContinue
    function ls { eza --icons @args }
    function ll { eza -l --icons --git @args }
    function la { eza -la --icons --git @args }
    function lt { eza --tree --icons @args }
}

if (Get-DotfilesCommand 'lazygit') {
    function lg { lazygit @args }
}

if (Get-DotfilesCommand 'nvim') {
    $env:EDITOR = 'nvim'
    $env:VISUAL = 'nvim'
}

# --- Quick navigation ---
function .. { Set-Location .. }
function ... { Set-Location ../.. }
function .... { Set-Location ../../.. }

# --- Native-call module isolation (shared by the Claude and Codex launchers) ---
# Every native CLI launched below can spawn Windows PowerShell 5.1 as a child
# (Codex runs its updater that way). A WinPS child that inherits PS7's PSModulePath resolves
# modules against PS7-only directories, so even built-in cmdlets (Get-FileHash,
# ConvertFrom-Json, Get-Content) fail to load and the child dies. Clearing the
# variable lets each child rebuild its own defaults from its own install paths;
# the caller's value is restored afterwards so the session is unaffected.
#
# This guard spans the WHOLE native invocation, not just the child-spawn step:
# for `claude exec` or `codex exec` that is an entire agent session. That is
# deliberate and still correct, because anything spawned underneath rebuilds its
# own module path -- but do not read it as an updater-only workaround.
#
# Callers MUST assign their argument list to a named variable and reference THAT
# inside the scriptblock. `@args` inside a scriptblock refers to the scriptblock's
# own (empty) argument list, which silently drops every argument passed.
function _Invoke-WithIsolatedModulePath {
    param([scriptblock]$Action)
    $previousModulePath = $env:PSModulePath
    try {
        $env:PSModulePath = $null
        & $Action
    }
    finally { $env:PSModulePath = $previousModulePath }
}

function _Invoke-IsolatedNative {
    param([string]$Name, [object[]]$Arguments)
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) {
        Write-Error "$Name command not found"
        return
    }
    _Invoke-WithIsolatedModulePath { & $command.Source @Arguments }
}

function claude { _Invoke-IsolatedNative claude $args }
function codex { _Invoke-IsolatedNative codex $args }

function Set-DotfilesCache {
    param([string]$Path, [string]$Content)

    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path)) | Out-Null
    # Several tabs can start together. Publish a complete file so another shell
    # never dot-sources a partially written init script.
    $temporary = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temporary, $Content, [Text.UTF8Encoding]::new($true))
        [IO.File]::Move($temporary, $Path, $true)
    }
    finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}

function Get-DotfilesInitScript {
    param([string]$Name, $Command, [string[]]$Arguments)

    $cache = [IO.Path]::Combine($dotfilesCacheDir, "$Name.ps1")
    $binary = [IO.FileInfo]::new($Command.Source)
    # File metadata invalidates the cache after upgrades without spawning --version.
    # Include the executable path and init options: both affect generated code.
    $identity = "# dotfiles-init: $($binary.FullName)|$($binary.Length)|$($binary.LastWriteTimeUtc.Ticks)|$($Arguments -join ' ')"
    if (-not [IO.File]::Exists($cache) -or
        -not [IO.File]::ReadAllText($cache).StartsWith("$identity`r`n")) {
        $init = (& $Command.Source @Arguments) -join "`r`n"
        # 322 (0x142) / 130 = interrupted (Ctrl+C, Windows shutdown). Reuse the
        # last good cache silently instead of killing the profile mid-shutdown.
        if ($LASTEXITCODE -in @(322, 130)) {
            return $(if ([IO.File]::Exists($cache)) { $cache })
        }
        if ($LASTEXITCODE -ne 0) { throw "$Name init failed (exit $LASTEXITCODE)" }
        Set-DotfilesCache $cache "$identity`r`n$init`r`n"
    }
    return $cache
}

# --- Pure-.NET Git discovery (shared by prompt + zero-spawn git completion) ---
function Resolve-DotfilesGitDir {
    param([string]$StartPath)

    $dir = $StartPath
    while ($dir) {
        $candidate = [IO.Path]::Combine($dir, '.git')
        if ([IO.Directory]::Exists($candidate)) {
            return $candidate
        }
        if ([IO.File]::Exists($candidate)) {
            $line = [IO.File]::ReadLines($candidate) | Select-Object -First 1
            if ($line -and $line.StartsWith('gitdir:')) {
                $rel = $line.Substring(7).Trim()
                if ([IO.Path]::IsPathRooted($rel)) { return $rel }
                return [IO.Path]::GetFullPath([IO.Path]::Combine($dir, $rel))
            }
        }
        $parent = [IO.Path]::GetDirectoryName($dir)
        if ($parent -eq $dir) { break }
        $dir = $parent
    }
    return $null
}

# --- Zero-spawn Git Tab completion (subcommands, branches, remotes, tags) ---
if ($dotfilesInteractive -and (Get-DotfilesCommand 'git')) {
    $script:dotfilesGitCommands = @(
        'add', 'am', 'apply', 'bisect', 'blame', 'branch', 'checkout',
        'cherry-pick', 'clean', 'clone', 'commit', 'config', 'describe',
        'diff', 'fetch', 'grep', 'init', 'log', 'merge', 'mv', 'pull',
        'push', 'rebase', 'reflog', 'remote', 'reset', 'restore', 'revert',
        'rm', 'show', 'stash', 'status', 'submodule', 'switch', 'tag', 'worktree'
    )
    $script:dotfilesGitSubcommands = @{
        stash     = @('push', 'pop', 'apply', 'list', 'show', 'drop', 'clear', 'branch')
        remote    = @('-v', 'add', 'remove', 'rename', 'set-url', 'show', 'prune', 'get-url')
        worktree  = @('add', 'list', 'lock', 'move', 'prune', 'remove', 'repair', 'unlock')
        submodule = @('add', 'status', 'init', 'deinit', 'update', 'sync', 'foreach')
        bisect    = @('start', 'bad', 'good', 'reset', 'skip', 'log', 'replay', 'run')
    }
    $script:dotfilesGitRefCommands = [System.Collections.Generic.HashSet[string]]::new(
        [string[]]@('checkout', 'switch', 'branch', 'merge', 'rebase', 'diff', 'log', 'show', 'reset', 'cherry-pick', 'push', 'pull', 'fetch', 'worktree', 'revert')
    )

    Register-ArgumentCompleter -Native -CommandName git -ScriptBlock {
        param($wordToComplete, $commandAst, $cursorPosition)

        $elements = $commandAst.CommandElements
        $tokens = [System.Collections.Generic.List[string]]::new()
        for ($i = 1; $i -lt $elements.Count; $i++) {
            $text = $elements[$i].Extent.Text
            if ($elements[$i].Extent.EndOffset -lt $cursorPosition) {
                $tokens.Add($text)
            }
        }

        # First non-flag token is the git subcommand.
        $sub = $null
        foreach ($t in $tokens) {
            if (-not $t.StartsWith('-')) { $sub = $t; break }
        }

        if (-not $sub) {
            foreach ($cmd in $script:dotfilesGitCommands) {
                if ($cmd.StartsWith($wordToComplete, [StringComparison]::OrdinalIgnoreCase)) {
                    [System.Management.Automation.CompletionResult]::new($cmd, $cmd, 'ParameterValue', $cmd)
                }
            }
            return
        }

        if ($tokens.Count -eq 1 -and $script:dotfilesGitSubcommands.ContainsKey($sub)) {
            foreach ($sc in $script:dotfilesGitSubcommands[$sub]) {
                if ($sc.StartsWith($wordToComplete, [StringComparison]::OrdinalIgnoreCase)) {
                    [System.Management.Automation.CompletionResult]::new($sc, $sc, 'ParameterValue', $sc)
                }
            }
            return
        }

        if ($script:dotfilesGitRefCommands.Contains($sub) -and -not $wordToComplete.StartsWith('-')) {
            $loc = $executionContext.SessionState.Path.CurrentLocation
            if ($loc.Provider.Name -ne 'FileSystem') { return }
            $gitDir = Resolve-DotfilesGitDir $loc.ProviderPath
            if (-not $gitDir) { return }

            # Worktrees store shared refs in commondir.
            $commonDir = $gitDir
            $commonFile = [IO.Path]::Combine($gitDir, 'commondir')
            if ([IO.File]::Exists($commonFile)) {
                $rel = ([IO.File]::ReadAllText($commonFile)).Trim()
                $commonDir = if ([IO.Path]::IsPathRooted($rel)) { $rel } else { [IO.Path]::GetFullPath([IO.Path]::Combine($gitDir, $rel)) }
            }

            $refs = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
            foreach ($bucket in @('heads', 'remotes', 'tags')) {
                $refRoot = [IO.Path]::Combine($commonDir, 'refs', $bucket)
                if ([IO.Directory]::Exists($refRoot)) {
                    $prefixLen = $refRoot.Length + 1
                    foreach ($file in [IO.Directory]::EnumerateFiles($refRoot, '*', [IO.SearchOption]::AllDirectories)) {
                        $name = $file.Substring($prefixLen).Replace('\', '/')
                        if ($bucket -eq 'remotes') {
                            $slash = $name.IndexOf('/')
                            if ($slash -gt 0) {
                                $null = $refs.Add($name.Substring(0, $slash))
                                if (-not $name.EndsWith('/HEAD')) { $null = $refs.Add($name) }
                            }
                        } else {
                            $null = $refs.Add($name)
                        }
                    }
                }
            }
            $packed = [IO.Path]::Combine($commonDir, 'packed-refs')
            if ([IO.File]::Exists($packed)) {
                foreach ($line in [IO.File]::ReadLines($packed)) {
                    if ($line.Length -lt 42 -or $line[0] -eq '#' -or $line[0] -eq '^') { continue }
                    $sp = $line.IndexOf(' ')
                    if ($sp -lt 0) { continue }
                    $ref = $line.Substring($sp + 1)
                    if ($ref.StartsWith('refs/heads/')) { $null = $refs.Add($ref.Substring(11)) }
                    elseif ($ref.StartsWith('refs/tags/')) { $null = $refs.Add($ref.Substring(10)) }
                    elseif ($ref.StartsWith('refs/remotes/') -and -not $ref.EndsWith('/HEAD')) {
                        $r = $ref.Substring(13)
                        $null = $refs.Add($r)
                        $slash = $r.IndexOf('/')
                        if ($slash -gt 0) { $null = $refs.Add($r.Substring(0, $slash)) }
                    }
                }
            }
            $null = $refs.Add('HEAD')

            foreach ($r in ($refs | Sort-Object)) {
                if ($r.StartsWith($wordToComplete, [StringComparison]::OrdinalIgnoreCase)) {
                    [System.Management.Automation.CompletionResult]::new($r, $r, 'ParameterValue', $r)
                }
            }
        }
    }
}

# --- Prompt + smart cd (pure PowerShell Tokyo Night Robbyrussell; 0 .exe spawns) ---
# ~/.cache/dotfiles is delete-safe: it rebuilds on the next shell start.
# Dot-source at script scope: loading inside a helper would scope away definitions.
$dotfilesCacheDir = "$HOME\.cache\dotfiles"

if ($dotfilesInteractive) {
    $script:dotfilesEsc = [char]27
    $script:dotfilesCReset  = "$($script:dotfilesEsc)[0m"
    $script:dotfilesCGreen  = "$($script:dotfilesEsc)[1;38;2;158;206;106m"
    $script:dotfilesCRed    = "$($script:dotfilesEsc)[1;38;2;247;118;142m"
    $script:dotfilesCPurple = "$($script:dotfilesEsc)[1;38;2;187;154;247m"
    $script:dotfilesCCyan   = "$($script:dotfilesEsc)[1;38;2;125;207;255m"
    $script:dotfilesCBlue   = "$($script:dotfilesEsc)[1;38;2;122;162;247m"
    $script:dotfilesCMuted  = "$($script:dotfilesEsc)[38;2;86;95;137m"
    $script:dotfilesArrow   = [char]0x279C
    $script:dotfilesViSym   = [char]0x276E
    $script:dotfilesEllip   = [char]0x2026
    $script:dotfilesLastHistId = -1
    $script:dotfilesLastOk = $true
    $script:dotfilesLastDuration = ''

    function global:prompt {
        $origDollarQuestion = $?
        $origLastExitCode = $global:LASTEXITCODE

        if ($script:dotfilesInViToggle) {
            $script:dotfilesInViToggle = $false
            $ok = $script:dotfilesLastOk
            $durText = $script:dotfilesLastDuration
        } else {
            # In PowerShell 7+, both cmdlet failures and non-zero native exits set $? = $false,
            # while a subsequent succeeding cmdlet resets $? = $true without clearing $LASTEXITCODE.
            $ok = $origDollarQuestion
            $script:dotfilesLastOk = $ok
            $durText = ''
            $lastCmd = Get-History -Count 1 -ErrorAction SilentlyContinue
            if ($lastCmd -and $lastCmd.Id -ne $script:dotfilesLastHistId) {
                $script:dotfilesLastHistId = $lastCmd.Id
                $ms = [int]($lastCmd.EndExecutionTime - $lastCmd.StartExecutionTime).TotalMilliseconds
                if ($ms -ge 1000) {
                    $ts = [TimeSpan]::FromMilliseconds($ms)
                    if ($ts.TotalHours -ge 1) {
                        $durText = "$([int][Math]::Floor($ts.TotalHours))h$($ts.Minutes)m$($ts.Seconds)s"
                    } elseif ($ts.TotalMinutes -ge 1) {
                        $durText = "$($ts.Minutes)m$($ts.Seconds)s"
                    } else {
                        $durText = "$($ts.Seconds)s"
                    }
                }
            }
            $script:dotfilesLastDuration = $durText
        }

        $sb = [System.Text.StringBuilder]::new(128)
        $loc = $executionContext.SessionState.Path.CurrentLocation
        $isFs = ($loc.Provider.Name -eq 'FileSystem')

        # Report cwd to the terminal (OSC 7)
        if ($isFs) {
            $oscPath = $loc.ProviderPath.Replace('\', '/')
            $null = $sb.Append("$($script:dotfilesEsc)]7;file://$env:COMPUTERNAME/$oscPath$($script:dotfilesEsc)\")
        }

        # Character (Vi command mode -> purple ❮, otherwise green/red ➜)
        if ($script:dotfilesViMode -eq 'Command') {
            $null = $sb.Append($script:dotfilesCPurple).Append($script:dotfilesViSym).Append($script:dotfilesCReset).Append(' ')
        } elseif ($ok) {
            $null = $sb.Append($script:dotfilesCGreen).Append($script:dotfilesArrow).Append($script:dotfilesCReset).Append(' ')
        } else {
            $null = $sb.Append($script:dotfilesCRed).Append($script:dotfilesArrow).Append($script:dotfilesCReset).Append(' ')
        }

        # Directory (truncation_length = 1)
        if ($isFs) {
            $p = $loc.ProviderPath.TrimEnd('\', '/')
            if ($p.Equals($HOME.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) {
                $dirName = '~'
            } else {
                $leaf = [IO.Path]::GetFileName($p)
                $dirName = if ($leaf) { $leaf } else { "$p\" }
            }
        } else {
            $dirName = $loc.Path
        }
        $null = $sb.Append($script:dotfilesCCyan).Append($dirName).Append($script:dotfilesCReset).Append(' ')

        # Git branch + state (pure .NET, zero subprocesses)
        if ($isFs) {
            $gitDir = Resolve-DotfilesGitDir $loc.ProviderPath
            if ($gitDir) {
                $headFile = [IO.Path]::Combine($gitDir, 'HEAD')
                if ([IO.File]::Exists($headFile)) {
                    $head = ([IO.File]::ReadAllText($headFile)).Trim()
                    $branch = if ($head.StartsWith('ref: refs/heads/')) {
                        $head.Substring(16)
                    } elseif ($head.StartsWith('ref: ')) {
                        $head.Substring(5)
                    } elseif ($head.Length -ge 7) {
                        $head.Substring(0, 7)
                    } else {
                        $head
                    }
                    if ($branch.Length -gt 28) {
                        $branch = $branch.Substring(0, 27) + $script:dotfilesEllip
                    }
                    $null = $sb.Append($script:dotfilesCBlue).Append('git:(').Append($script:dotfilesCRed).Append($branch).Append($script:dotfilesCBlue).Append(')').Append($script:dotfilesCReset).Append(' ')
                }

                $state = $null
                $rebaseMerge = [IO.Path]::Combine($gitDir, 'rebase-merge')
                $rebaseApply = [IO.Path]::Combine($gitDir, 'rebase-apply')
                if ([IO.Directory]::Exists($rebaseMerge)) {
                    $cur = [IO.Path]::Combine($rebaseMerge, 'msgnum')
                    $tot = [IO.Path]::Combine($rebaseMerge, 'end')
                    $state = if ([IO.File]::Exists($cur) -and [IO.File]::Exists($tot)) {
                        "REBASING $(([IO.File]::ReadAllText($cur)).Trim())/$(([IO.File]::ReadAllText($tot)).Trim())"
                    } else { 'REBASING' }
                } elseif ([IO.Directory]::Exists($rebaseApply)) {
                    $label = if ([IO.File]::Exists([IO.Path]::Combine($rebaseApply, 'rebasing'))) { 'REBASING' }
                        elseif ([IO.File]::Exists([IO.Path]::Combine($rebaseApply, 'applying'))) { 'AM' }
                        else { 'AM/REBASE' }
                    $cur = [IO.Path]::Combine($rebaseApply, 'next')
                    $tot = [IO.Path]::Combine($rebaseApply, 'last')
                    $state = if ([IO.File]::Exists($cur) -and [IO.File]::Exists($tot)) {
                        "$label $(([IO.File]::ReadAllText($cur)).Trim())/$(([IO.File]::ReadAllText($tot)).Trim())"
                    } else { $label }
                } elseif ([IO.File]::Exists([IO.Path]::Combine($gitDir, 'MERGE_HEAD'))) {
                    $state = 'MERGING'
                } elseif ([IO.File]::Exists([IO.Path]::Combine($gitDir, 'CHERRY_PICK_HEAD'))) {
                    $state = 'CHERRY-PICKING'
                } elseif ([IO.File]::Exists([IO.Path]::Combine($gitDir, 'REVERT_HEAD'))) {
                    $state = 'REVERTING'
                } elseif ([IO.File]::Exists([IO.Path]::Combine($gitDir, 'BISECT_LOG'))) {
                    $state = 'BISECTING'
                }
                if ($state) {
                    $null = $sb.Append($script:dotfilesCMuted).Append($state).Append($script:dotfilesCReset).Append(' ')
                }
            }
        }

        # Command duration (>= 1s)
        if ($durText) {
            $null = $sb.Append('took ').Append($script:dotfilesCMuted).Append($durText).Append($script:dotfilesCReset).Append(' ')
        }

        # Running background jobs
        $jobCount = @(Get-Job -State Running -ErrorAction SilentlyContinue).Count
        if ($jobCount -gt 0) {
            $null = $sb.Append($script:dotfilesCMuted).Append('+').Append($jobCount).Append($script:dotfilesCReset).Append(' ')
        }

        $global:LASTEXITCODE = $origLastExitCode
        return $sb.ToString()
    }
}

if ($dotfilesZoxideCommand) {
    # --hook pwd only spawns zoxide.exe when $PWD actually changes, avoiding
    # per-Enter process overhead while still learning visited directories.
    $cache = Get-DotfilesInitScript 'zoxide' $dotfilesZoxideCommand @('init', 'powershell', '--hook', 'pwd')
    if ($cache) { . $cache }
}

# Atuin shell hooks are intentionally omitted on Windows: spawning atuin.exe
# before and after every command triggers corporate process inspection on every
# Enter. Ctrl+R uses lazy PSFzf over native PSReadLine history; atuin remains
# directly on PATH for manual use, and WSL/Linux keeps full Atuin hooks.
