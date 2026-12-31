# Dotfiles

Zsh, tmux, Neovim and agent configs for **Debian/Ubuntu (including WSL), Arch,
Fedora, macOS and native Windows**, managed by [chezmoi](https://chezmoi.io).
Everything installs at its latest version, except Windows Python, pinned to
one minor line (`python314`) because the global venv is built on it.

## Contents

- **Shell:** zsh with Oh My Zsh, starship, atuin, zoxide, fzf; PowerShell 7 on Windows
- **Terminal:** Alacritty (Windows, Solarized Dark), herdr panes and tabs, tmux in WSL/Linux
- **Editor:** Neovim with built-in `vim.pack`, solarized-osaka, clangd / rust-analyzer / ty
- **Git:** lazygit and delta
- **Tools and runtimes:** mise on Linux and macOS (python, rust, uv, every CLI tool); Scoop on Windows
- **Agents:** Claude Code, Codex, Antigravity and opencode settings, plus this repo's Claude Code mods

## Install

Install chezmoi with your package manager (`brew install chezmoi`,
`scoop install chezmoi`, `pacman -S chezmoi`, ...), then:

```bash
chezmoi init --apply neoslusion/dotfiles
```

Or from an existing clone, so the checkout you edit is what gets applied:

```bash
chezmoi init --apply --source ~/sandboxes/dotfiles
```

On Windows run this from a **non-elevated** pwsh 7 (Scoop refuses an elevated
shell), then restart the terminal once so `XDG_CONFIG_HOME` takes effect.

What `apply` does:

1. Writes the files under `home/` into your home directory.
2. Runs `home/.chezmoiscripts/`, each only when its input changed:
   - **install-packages:** the base packages from `home/.chezmoidata/packages.yaml`
     (apt, pacman, dnf, Homebrew or Scoop), then on Linux and macOS mise and
     the tools in `~/.config/mise/config.toml`. Sets delta as git's pager.
   - **windows-setup:** sets `XDG_CONFIG_HOME=~\.config` so Windows Neovim,
     lazygit and herdr read the same `~/.config` as Unix, and adds one line to
     `$PROFILE` that loads `~\PowerShell\dotfiles.profile.ps1`.
   - **register-claude-mods:** registers `~/.claude/mods` as the `my-mods`
     marketplace through the `claude` CLI (skipped when `claude` is missing).
3. Clones Oh My Zsh, its plugins and TPM, and the JetBrainsMono Nerd Font on
   Linux (`home/.chezmoiexternal.toml.tmpl`).

The Claude Code and Codex CLIs are not installed for you: use their own installers.

## Everyday

```bash
chezmoi diff               # what apply would change
chezmoi apply              # deploy the repo
chezmoi apply ~/.config/nvim   # one target only
chezmoi re-add             # pull live edits of managed files back into the repo
chezmoi update             # git pull + apply
mise upgrade               # update the Unix tools; Windows: scoop update *
```

Run `pre-commit install` once per clone: it runs gitleaks on every commit.

## How files are managed

- **Plain files** (`dot_config/nvim/...`) are overwritten on apply.
- **`create_` files** are written only when missing, because the tool edits
  them at runtime: herdr's `config.toml`, Codex `config.toml`, opencode's
  `opencode.json`, Antigravity's `mcp.json`, `~/.wslconfig`, and the
  `~/.secrets/env.sh` / `env.ps1` scaffolds.
- **`modify_` files** are merged into the live file, because rtk, `/plugin` and
  the agents write to them too:
  - `~/.claude/settings.json` and Antigravity's `settings.json`: repo keys win,
    nested objects merge, other keys are kept. A key deleted from the repo is
    not removed from the live file. Claude's `permissions` lists deny force
    pushes and ask before `git push` or `rm -rf`; they replace the live lists,
    so add extra rules to the repo copy.
  - `~/.claude/CLAUDE.md`, `~/.claude/AGENTS.md`, `~/.codex/AGENTS.md` and `~/.zprofile` only get
    their import or source line appended when it is missing.
- `ENGINEERING.md` (shared engineering guidance) is deployed to every agent
  home from one copy in `home/.chezmoitemplates/`.

**No credentials live in this repo.** Put machine-local exports in
`~/.secrets/env.sh` (zsh) or `~\.secrets\env.ps1` (pwsh), and log in with
`claude` / `codex login`.

## Claude Code theme and status line

The color theme is `~/.claude/themes/solarized-osaka.json`, with colors taken from
the Neovim theme's `vivid` style.

Claude Code and Antigravity each have a status line in Rust
(`cc-statusline.rs`, `agy-statusline.rs`) and a slower Python version
(`statusline.py`) for machines without `rustc`. `chezmoi apply` builds the Rust
ones into `~/.local/bin` (`D:\.local\bin` on Windows with a D: drive) whenever
their source changes. Linux and macOS switch to them right away, Windows on the
next apply. A different `statusLine.command` you set yourself is kept.

Antigravity's program is also its safety hook: it blocks deleting a drive or
home folder and force pushes to `main`, and asks before commands such as
`git reset --hard`. It guards against accidents and is not a sandbox.

After changing one version, change the other and run:

```bash
python3 tests/test_statusline.py ~/.local/bin/cc-statusline
python3 tests/test_agy_guard.py ~/.local/bin/agy-statusline
```

## Claude Code mods

`home/dot_claude/mods/` deploys to `~/.claude/mods/`: `pretty-tools` (tool calls
drawn as blocks with their diff or output) and `code-pet` (a pixel-art dragon
above the prompt that grows with commits and passing tests, reacts to what Claude
does and shows a test light; `/pet` hides it, `/pet feed`, `pat`, `color`,
`name <text>` and `stats` do the rest). It needs about 64 columns for the full
scene and draws a small text pet below that.
When deleting a mod, add its folder to `home/.chezmoiremove`, or the deployed
copy stays behind.

## Neovim

Plugins come from Neovim's built-in `vim.pack` (the first launch asks to
install them); update with `:lua vim.pack.update()`. Mason installs clangd,
rust-analyzer and ty. Format on save runs only
for filetypes with a formatter (stylua, shfmt); `<leader>f` formats manually.
Clangd finds `compile_commands.json` in `Build/`, `build/`, `out/build/` and
`cmake-build-*`. Machine-local plugins go in `lua/plugins/local.lua`, which git
ignores.

On Windows, treesitter builds parsers with zig.

## Keys

One set of Alt chords across herdr and tmux (Neovim shares `Alt + h/j/k/l`;
its own keys use `Space`, `;` and `s`):

| Key | Action |
| :--- | :--- |
| `Alt + h / j / k / l` | Focus pane (or Neovim split under tmux) |
| `Alt + n` / `Alt + -` | Split side-by-side / stacked |
| `Alt + z` | Zoom pane |
| `Alt + q` | Close pane |
| `Alt + t` | New tab / window |
| `Alt + ]` / `[`, `Alt + 1..9` | Next / previous / direct tab |
| `Alt + w` | Workspace / session picker |
| `Alt + g` | Lazygit popup |

See [KEYBINDINGS.md](KEYBINDINGS.md) for the full list.

## Notes

- **macOS terminal:** set Option to act as Meta (iTerm2: Profiles > Keys >
  Left Option Key `Esc+`; Terminal.app: Use Option as Meta key) so the Alt
  chords work.
- **tmux** is installed but does not auto-attach; `DOTFILES_TMUX=1` (for
  example in `~/.secrets/env.sh`) restores the auto-attached `Main` session.
- **Windows PowerShell profile** stays on the local disk: `$PROFILE` (often in
  OneDrive-redirected Documents) only dot-sources
  `~\PowerShell\dotfiles.profile.ps1`.
- **Windows updates:** use `scoop update`, not an app's own self-updater,
  which can replace Scoop's launcher. `herdr update` updates herdr.

## Repository layout

- `.chezmoiroot`: makes `home/` the chezmoi source; everything else here is repo tooling.
- `home/`: the files deployed to `$HOME`, in chezmoi naming (`dot_`, `create_`, `modify_`).
- `home/.chezmoidata/packages.yaml`: package lists per platform.
- `home/.chezmoiscripts/`: the install and setup scripts.
- `home/.chezmoitemplates/`: shared sources (settings, ENGINEERING.md).
- `.github/workflows/ci.yml`: gitleaks, shellcheck, and a full `chezmoi init --apply` on Ubuntu, macOS, Arch, Fedora and Windows.

## License

[Apache-2.0](LICENSE). You may use, modify, and redistribute this repo; keep
the [NOTICE](NOTICE) file, which credits the author, with any copy or
derivative.
