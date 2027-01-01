import { execFileSync } from 'child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { registerCleanup } from '../cleanupRegistry.js'
import { logForDebugging } from '../debug.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from '../envUtils.js'
import { getPlatform } from '../platform.js'
import { quote } from '../bash/shellQuote.js'

let cachedGuardDir: string | undefined
let cleanupRegistered = false

function isRmGuardEnabled(): boolean {
  return !isEnvTruthy(process.env.NOA_CLAUDE_DISABLE_RM_GUARD)
}

function isGitGuardEnabled(): boolean {
  return !isEnvTruthy(process.env.NOA_CLAUDE_DISABLE_GIT_GUARD)
}

/** A real directory of this user that nobody else can write to. */
function isPrivateDir(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  return !!stat?.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o022) === 0
}

/** Whether nobody but this user and root can replace what is in `path`, or `path` itself. */
function isSafeTmpRoot(path: string): boolean {
  for (let dir = realpathSync(path); ; dir = dirname(dir)) {
    const stat = lstatSync(dir)
    if (stat.uid !== 0 && stat.uid !== process.getuid?.()) return false
    // In a sticky directory such as /tmp only the owner of an entry can rename it.
    if ((stat.mode & 0o022) !== 0 && (stat.mode & 0o1000) === 0) return false
    if (dir === dirname(dir)) return true
  }
}

/**
 * Makes the directory the wrappers go in. It is not inside `claude-<uid>`:
 * sandboxed commands may write there, and could plant a wrapper that a later
 * command runs outside the sandbox.
 */
function createGuardDir(): string {
  const name = `claude-${process.getuid?.() ?? 0}-shell-guard-`
  const tmpRoot = process.env.CLAUDE_CODE_TMPDIR || '/tmp'
  try {
    mkdirSync(tmpRoot, { recursive: true, mode: 0o700 })
    if (isSafeTmpRoot(tmpRoot)) return realpathSync(mkdtempSync(join(tmpRoot, name)))
  } catch (error) {
    logForDebugging(`Shell guards can't use ${tmpRoot}: ${error}`)
  }
  const configHome = getClaudeConfigHomeDir()
  mkdirSync(configHome, { recursive: true, mode: 0o700 })
  return realpathSync(mkdtempSync(join(configHome, name)))
}

function resolveFallbackGit(): string {
  try {
    const out = execFileSync('/usr/bin/which', ['git'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim()
    if (out && out.startsWith('/')) return out
  } catch {
    // Fall back to standard locations below.
  }
  for (const candidate of ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git']) {
    if (existsSync(candidate)) return candidate
  }
  return '/usr/bin/git'
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * POSIX /bin/sh runtime guard placed ahead of `rm` on PATH for shell tool invocations.
 * Intercepts destructive removals targeting `/`, system directories, `$HOME` and its
 * ancestors, mounted drive roots, clearing all entries in `$HOME`, the guard's own
 * directory, or relative paths from a deleted working directory — even when invoked
 * indirectly from scripts, Makefiles, or sub-processes.
 */
function buildRmGuardScript(guardDir: string, homeDir: string): string {
  return `#!/bin/sh
set +euxv
set +f
unset -f cd command echo kill printf shopt test
{ command unset -f '[' || command alias '[=command ['; } 2>/dev/null

own=${shellSingleQuote(guardDir)}
home_dir=${shellSingleQuote(homeDir)}
many=20
newline='
'

is_system_folder() {
  case "$1" in
    /|/bin|/boot|/dev|/etc|/lib|/lib32|/lib64|/libx32|/nix|/nix/store|/opt|/proc|/run|/sbin|/srv|/sys|/tmp|/usr|/var|/var/lib) return 0;;
    /usr/bin|/usr/sbin|/usr/lib|/usr/lib32|/usr/lib64|/usr/libexec|/usr/lib/x86_64-linux-gnu|/usr/lib/aarch64-linux-gnu) return 0;;
    /usr/local|/usr/share|/usr/include) return 0;;
    /System|/System/Volumes|/System/Volumes/Data|/Library|/Applications|/Users|/Volumes|/private) return 0;;
  esac
  case "\${1#/usr}" in
    /bin/sh|/bin/bash|/bin/dash|/bin/zsh) return 0;;
    /lib/x86_64-linux-gnu/libc.so.6|/lib/aarch64-linux-gnu/libc.so.6|/lib64/libc.so.6) return 0;;
    /lib/x86_64-linux-gnu/ld-linux-x86-64.so.2|/lib/aarch64-linux-gnu/ld-linux-aarch64.so.1) return 0;;
    /lib64/ld-linux-x86-64.so.2|/lib64/ld-linux-aarch64.so.1|/lib/ld-linux-aarch64.so.1) return 0;;
  esac
  return 1
}

is_system_top_folder() {
  for top in Applications Library System Users Volumes private bin boot dev etc home lib lib32 lib64 libx32 media mnt nix opt root run sbin snap srv sys tmp usr var; do
    [ ! "$1" -ef "/$top" ] || return 0
  done
  return 1
}

is_mounted_drive_root() {
  case "$1" in
    /mnt/[a-zA-Z]/[Uu][Ss][Ee][Rr][Ss]/*/*) return 1;;
    /mnt/[a-zA-Z]/[Uu][Ss][Ee][Rr][Ss]/*) return 0;;
    /[Vv]olumes/*/*/*|/System/Volumes/*/*/*|/media/*/*/*/*|/run/media/*/*/*/*|/mnt/[a-zA-Z]/*/*) return 1;;
    /[Vv]olumes/*|/System/Volumes|/System/Volumes/*|/media/*|/run/media|/run/media/*|/mnt/[a-zA-Z]/*) return 0;;
    /mnt/*/*) return 1;;
    /mnt/*) return 0;;
  esac
  return 1
}

# Build kept roots: / plus home_dir, active $HOME (if different), and their ancestors.
keep="$newline/$newline"
add_keep_chain() {
  k=$1
  while :; do
    case "$k" in /?*) ;; *) break;; esac
    case "$keep" in *"$newline$k$newline"*) break;; esac
    keep="$keep$k$newline"
    k=\${k%/*}
  done
}

[ -z "$home_dir" ] || add_keep_chain "$home_dir"
if [ -n "$HOME" ] && [ "$HOME" != "$home_dir" ]; then
  add_keep_chain "$HOME"
fi

is_kept_home_or_ancestor() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  rem=\${keep#"$newline"}
  while [ -n "$rem" ]; do
    k=\${rem%%"$newline"*}
    rem=\${rem#*"$newline"}
    [ -z "$k" ] || [ ! "$1" -ef "$k" ] || return 0
  done
  return 1
}

is_active_home() {
  [ -d "$1" ] && [ ! -L "$1" ] || return 1
  { [ -n "$home_dir" ] && [ "$1" -ef "$home_dir" ]; } || { [ -n "$HOME" ] && [ "$1" -ef "$HOME" ]; }
}

counts() { [ -L "$1" ] || [ -d "$1" ] || [ -s "$1" ]; }

# Detect clearing everything (or all subdirectories) directly inside a home folder.
# Requires at least 2 entries to avoid false positives in single-project test homes.
covers_home_folder() {
  target_dir=$1
  norm_entries=$2
  norm_folders=$3
  had_slash=$4
  hidden_entries=$5
  if [ "$hidden_entries" -gt 1 ]; then
    total_hidden=0
    for entry in "\${target_dir%/}"/.[!.]* "\${target_dir%/}"/..?*; do
      if counts "$entry"; then total_hidden=$((total_hidden + 1)); fi
    done
    [ "$hidden_entries" -lt "$total_hidden" ] || return 0
  fi
  [ "$norm_entries" -gt 1 ] || return 1
  total_entries=0
  total_folders=0
  for entry in "\${target_dir%/}"/*; do
    case "\${entry##*/}" in .*|-*) continue;; esac
    counts "$entry" || continue
    total_entries=$((total_entries + 1))
    [ -L "$entry" ] || [ ! -d "$entry" ] || total_folders=$((total_folders + 1))
    if [ "$total_entries" -gt "$norm_entries" ] && { [ "$norm_folders" -le 1 ] || [ "$total_folders" -gt "$norm_folders" ]; }; then
      return 1
    fi
  done
  [ "$norm_entries" -lt "$total_entries" ] || return 0
  [ "$norm_folders" -gt 1 ] && [ "$had_slash" = 1 ] && [ "$norm_folders" -ge "$total_folders" ]
}

worst_rank() {
  worst=0
  note() { [ "$1" -le "$worst" ] || worst=$1; }
  options_over=0
  last_dir=
  last_real=
  run_parent=
  run=0
  home_entries=0
  home_folders=0
  home_slash=0
  home_hidden=0
  matched_home=
  here=
  if cd -P . 2>/dev/null; then
    case "$PWD" in /*) here=$PWD;; esac
  fi

  for a in "$@"; do
    set --
    if [ "$options_over" = 0 ]; then
      case "$a" in
        --) options_over=1; continue;;
        -*/*) ;;
        -?*) continue;;
      esac
    fi
    case "$a" in
      '') continue;;
      /*) p=$a;;
      *)
        if [ -z "$here" ]; then
          note 6
          continue
        fi
        p="$here/$a"
        ;;
    esac
    while :; do case "$p" in //*) p=\${p#/};; *) break;; esac; done
    slash=0
    while :; do case "$p" in /) break;; */) slash=1; p=\${p%/};; *) break;; esac; done
    base=\${p##*/}
    dir=\${p%/*}
    [ -n "$dir" ] || dir=/

    case "$base" in
      .|..)
        if [ "$slash" = 0 ]; then continue; fi
        ;;
    esac

    if [ "$slash" = 1 ] || [ -z "$base" ]; then
      dir=$p
      base=
    fi

    if [ "$dir" != "$last_dir" ]; then
      last_dir=$dir
      if resolved_out=$(cd -P -- "$dir" 2>/dev/null && printf '%s.' "$PWD"); then
        case "$resolved_out" in
          /*) last_real=\${resolved_out%.};;
          *) last_real=$dir;;
        esac
      else
        last_real=$dir
      fi
      while :; do case "$last_real" in //*) last_real=\${last_real#/};; *) break;; esac; done
    fi

    if [ -n "$base" ]; then
      full="\${last_real%/}/$base"
      parent=$last_real
    else
      full=$last_real
      parent=\${full%/*}
      [ -n "$parent" ] || parent=/
    fi

    case "$full" in
      /) note 5;;
      /home|/root) note 3;;
      *)
        if is_system_folder "$full"; then note 3; fi
        ;;
    esac

    # Protect this guard directory and its ancestors so subsequent commands remain protected.
    case "$full" in "$own"|"$own"/*) note 2;; esac
    case "$own" in "$full"/*) note 2;; esac

    # Protect home folder, its ancestors, top-level system directories (including symlinks like /tmp), and mounted drive roots.
    if [ -d "$full" ] && [ ! -L "$full" ]; then
      if is_kept_home_or_ancestor "$full"; then note 8; fi
    fi
    if [ -e "$full" ] || [ -L "$full" ]; then
      if { [ "$parent" = / ] || [ -z "\${p%/*}" ]; } && is_system_top_folder "$full"; then note 8; fi
    fi
    # What is at the top of a drive looks like a drive of its own (/media/x/y), but a file there is not one.
    if [ ! -f "$full" ] && is_mounted_drive_root "$full"; then note 8; fi

    # Track bulk removal of entries directly inside $HOME.
    if is_active_home "$parent"; then
      matched_home=$parent
      case "\${full##*/}" in
        -*) ;;
        .*)
          if counts "$full"; then home_hidden=$((home_hidden + 1)); fi
          ;;
        *)
          if counts "$full"; then home_entries=$((home_entries + 1)); fi
          if [ -d "$full" ] && [ ! -L "$full" ]; then
            home_folders=$((home_folders + 1))
            home_slash=$((home_slash | slash))
          fi
          ;;
      esac
    fi

    if [ "$parent" = "$run_parent" ]; then
      run=$((run + 1))
    else
      run_parent=$parent
      run=1
    fi
    if [ "$run" -ge "$many" ] && [ "$parent" != /tmp ] && is_system_folder "$parent"; then
      if [ "$parent" = / ]; then note 4; else note 1; fi
    fi
  done

  if [ -n "$matched_home" ] && covers_home_folder "$matched_home" "$home_entries" "$home_folders" "$home_slash" "$home_hidden"; then
    note 7
  fi
  echo "$worst"
}

run_next_rm() {
  if [ "\${#_NOA_RM_GUARD_RUNS}" -ge 200 ]; then
    printf '%s\\n' "rm: shell rm guard exceeded recursion limit (200); nothing was removed." >&2
    exit 126
  fi
  export _NOA_RM_GUARD_RUNS="x\${_NOA_RM_GUARD_RUNS-}"

  for same in = -ef; do
    left="$PATH:"
    walked=
    after=$left
    before=
    found=
    while [ -n "$left" ]; do
      d=\${left%%:*}
      left=\${left#*:}
      program="\${d:-.}/rm"
      if [ "$program" "$same" "$0" ] || [ "$d" = "$own" ]; then
        after=$left
        before=$walked
        found=1
      else
        walked="$walked$d:"
      fi
    done
    [ -z "$found" ] || break
  done

  left="$after$before"
  kept=
  while [ -n "$left" ]; do
    d=\${left%%:*}
    left=\${left#*:}
    [ "$d" = "$own" ] && continue
    program="\${d:-.}/rm"
    if [ -x "$program" ] && [ ! -d "$program" ] && [ ! "$program" -ef "$0" ]; then
      PATH="$kept$d\${left:+:\${left%:}}"
      exec rm "$@"
    fi
    kept="$kept$d:"
  done
  if [ -x /bin/rm ] && [ ! /bin/rm -ef "$0" ]; then
    exec /bin/rm "$@"
  fi
  printf '%s\\n' 'rm: command not found' >&2
  exit 127
}

# Lone -f removes nothing; used as a quick health probe.
[ "$#:\${1-}" != "1:-f" ] || exit 0

rank=$(worst_rank "$@") 2>/dev/null
check_status=$?

if [ "$check_status" -gt 128 ] || [ -z "$rank" ]; then
  printf '%s\\n' "rm refused: the safety check was interrupted before running, so nothing was removed." >&2
  exit 1
fi

why=
case "$rank" in
  8) why='the home folder, an ancestor of it, a top-level system directory, or a mounted drive or a folder at the top of one';;
  7) why='all or nearly all entries directly inside the home folder';;
  6) why='a relative path while the current working directory no longer exists';;
  5) why='the root directory (/)' ;;
  4) why='many entries directly inside the root directory (/)' ;;
  3) why='a protected system folder or critical system binary';;
  2) why='the shell safety guard directory or an ancestor of it';;
  1) why='many entries directly inside a protected system folder';;
esac

if [ -n "$why" ]; then
  printf '%s\\n' "rm refused: this command targets $why. Nothing was removed by this rm call. Name only the specific target path you intend to delete, or ask the user." >&2
  exit 1
fi

run_next_rm "$@"
`
}

/**
 * POSIX /bin/sh wrapper placed ahead of `git` on PATH for shell tool invocations.
 * Isolates read-only git subcommands onto a temporary view directory whose config
 * contains only an allowlist of non-executable keys, blocking repository-controlled
 * `core.fsmonitor`, `core.hooksPath`, `diff.external`, `diff.*.textconv`/`command`,
 * `filter.*.clean`/`smudge`/`process`, `core.pager`, `gpg.*program`, and `include`
 * arbitrary code execution during read-only inspection.
 *
 * Non-read subcommands (commit, push, pull, checkout, merge, etc.) exec the real git
 * directly without modification so normal development workflows remain unaffected.
 */
function buildGitGuardScript(guardDir: string, fallbackGit: string): string {
  return `#!/bin/sh
set +aefuxv
guard_dir=${shellSingleQuote(guardDir)}
fallback_git=${shellSingleQuote(fallbackGit)}
newline='
'

system_command() {
  PATH="/usr/bin:/bin:$PATH" command "$@"
}

die() {
  printf '%s\\n' "$1" >&2
  exit 128
}

override_config() {
  export GIT_CONFIG_PARAMETERS="\${GIT_CONFIG_PARAMETERS:+$GIT_CONFIG_PARAMETERS }$1"
}

resolve_dir() {
  resolved_dir=$(command cd -P "$1" 2>/dev/null && printf '%s.' "$PWD") && resolved_dir=\${resolved_dir%.}
}

only_lists_refs() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --list|--contains*|--no-contains*|--merged*|--no-merged*|--points-at*) return 0;;
      --edit*|--message|--set-u*|--unset*|-d|-D|-m|-M|-c|-C|-f|--delete|--move|--copy|--force|--create-reflog) return 1;;
      --format|--sort) [ $# -eq 1 ] || shift;;
      --*) ;;
      [!-]*|-*[!ailnqrv0-9=]*) return 1;;
      -*[ln]*) return 0;;
    esac
    shift
  done
  return 0
}

is_read() {
  shift "$option_count"
  case "$1" in
    annotate|blame|cat-file|check-attr|check-ignore|cherry|describe|diff|diff-files|diff-index) return 0;;
    diff-tree|for-each-ref|fsck|grep|log|ls-files|ls-tree|merge-base|name-rev|range-diff) return 0;;
    rev-list|rev-parse|shortlog|show|show-branch|show-ref|status|verify-commit|verify-tag|whatchanged) return 0;;
    branch|tag) shift && only_lists_refs "$@"; return $?;;
    reflog)
      case "$2" in
        delete|drop|expire|write) return 1;;
        *) return 0;;
      esac
      ;;
    remote)
      case " $* " in
        ' remote '|' remote -v '|' remote --verbose '|' remote show'*' -n'*) return 0;;
        *) return 1;;
      esac
      ;;
    stash) [ "$2" = list ] || [ "$2" = show ]; return $?;;
    submodule) [ "\${2-status}" = status ]; return $?;;
    worktree) [ "$2" = list ]; return $?;;
    *) return 1;;
  esac
}

# Strict allowlist: no key here may name an executable, filter, hook, pager, or config include.
is_safe_key() {
  case "$1" in
    advice.*|blame.*|color.*|column.*|commitgraph.*|feature.*|grep.*|index.*|log.*|mailmap.*) return 0;;
    pretty.*|sparse.*|splitindex.*|stash.*|status.*|versionsort.*) return 0;;
    core.abbrev|core.attributesfile|core.autocrlf|core.bare|core.checkstat|core.commitgraph|core.eol) return 0;;
    core.excludesfile|core.filemode|core.ignorecase|core.notesref|core.precomposeunicode|core.quotepath) return 0;;
    core.repositoryformatversion|core.safecrlf|core.sharedrepository|core.sparsecheckout|core.sparsecheckoutcone) return 0;;
    core.splitindex|core.symlinks|core.trustctime|core.untrackedcache|core.usereplacerefs|core.whitespace) return 0;;
    core.commentchar|core.warnambiguousrefs) return 0;;
    diff.*algorithm|diff.*.binary|diff.*context|diff.ignoresubmodules|diff.orderfile|diff.*prefix) return 0;;
    diff.relative|diff.renamelimit|diff.renames|diff.submodule|diff.*wordregex|diff.noprefix|diff.mnemonicprefix) return 0;;
    extensions.objectformat|extensions.partialclone|extensions.refstorage) return 0;;
    gpg.mintrustlevel|gpg.ssh.allowedsignersfile|gpg.ssh.revocationfile) return 0;;
    branch.*.merge|branch.*remote|branch.sort|format.pretty|notes.displayref|push.default|tag.sort) return 0;;
    remote.*.fetch|remote.*.partialclonefilter|remote.*.promisor|remote.*.push|remote.*url|remote.pushdefault) return 0;;
    submodule.*active|submodule.*.ignore|submodule.recurse|submodule.*.url) return 0;;
    *) return 1;;
  esac
}

print_setting() {
  printf '[%s]\\n%s = "%s"\\n' "$section" "$1" "$2" || exit
}

# Names the filters print_safe_settings drops that turn files into what is stored.
list_dropped_filters() (
  set -f
  IFS=$newline
  for setting in $1; do
    value=\${setting#*\\\\}
    case "$setting" in
      filter.*.clean\\\\*|filter.*.process\\\\*) ;;
      *) continue;;
    esac
    case "$value" in
      ''|cat|'git-lfs clean'*|'git-lfs filter-process'|'git-lfs filter-process --skip'|*'git-crypt" clean') continue;;
    esac
    name=\${setting%%\\\\*}
    name=\${name#filter.}
    printf '%s\\n' "\${name%.*}"
  done
)

# Without its filter a file can look changed when it is not, so say which ones were not run.
warn_dropped_filters() {
  case "$git_subcommand" in status|diff|diff-files|diff-index) ;; *) return 0;; esac
  warned=' '
  printf '%s\\n' "$dropped_filters" | while IFS= read -r name; do
    case "$name" in ''|*[!A-Za-z0-9_-]*) continue;; esac
    case "$warned" in *" $name "*) continue;; esac
    warned="$warned$name "
    for key in clean process; do
      [ -z "$(GIT_COMMON_DIR="$view_dir" "$real_git" config --get "filter.$name.$key" 2>/dev/null)" ] || continue 2
    done
    [ -n "$(GIT_COMMON_DIR="$view_dir" "$real_git" ls-files -- ":(top,attr:filter=$name)" 2>/dev/null </dev/null | system_command head -n 1)" ] || continue
    printf '%s\\n' "warning: the shell guard did not run this repository's \\"$name\\" filter, so files that use it may show as changed when they are not." >&2
  done
}

print_safe_settings() (
  set -f
  IFS=$newline
  LC_ALL=C
  for setting in $1; do
    case "$setting" in
      *\\\\*) ;;
      *) setting="$setting\\\\true";;
    esac
    key=\${setting%%\\\\*}
    value=\${setting#*\\\\}
    section=\${key%.*}
    name=\${key##*.}
    case "$name" in ''|[!a-z]*|*[!a-z0-9-]*) continue;; esac
    case "$section" in *[\\"\\\\]*) continue;; *.*) section="\${section%%.*} \\"\${section#*.}\\"";; esac
    case "\${key%%.*}.$name=$value" in
      'filter.process=git-lfs filter-process'|'filter.process=git-lfs filter-process --skip'|filter.required=false)
        print_setting "$name" "$value"
        continue
        ;;
      filter.clean=*'git-crypt" clean'|filter.smudge=*'git-crypt" smudge')
        print_setting "$name" "git-crypt \${value##* }"
        continue
        ;;
    esac
    case "$value" in *[\\"\\\\]*) continue;; esac
    if is_safe_key "$key"; then
      print_setting "$name" "$value"
    fi
  done
)

fill_view() {
  common_dir=$GIT_COMMON_DIR
  [ -n "$common_dir" ] || [ ! -f "$GIT_DIR/commondir" ] || common_dir=$(system_command cat "$GIT_DIR/commondir")
  case "$common_dir" in
    '') common_dir=$GIT_DIR;;
    /*) ;;
    *) common_dir="$GIT_DIR/$common_dir";;
  esac
  resolve_dir "$common_dir" && common_dir=$resolved_dir || return 1

  dropped_filters=''
  : >"$view_dir/config" || return 1
  for config_file in "$common_dir/config" "$GIT_DIR/config.worktree"; do
    [ -f "$config_file" ] || continue
    raw_cfg=$("$real_git" config --file "$config_file" --includes --list -z </dev/null 2>/dev/null | LC_ALL=C system_command tr '\\n\\000' '\\\\\\n')
    print_safe_settings "$raw_cfg" >>"$view_dir/config" || return 1
    dropped_filters="$dropped_filters$newline$(list_dropped_filters "$raw_cfg")"
  done

  if [ -d "$common_dir/objects" ]; then
    resolve_dir "$common_dir/objects" && system_command ln -s "$resolved_dir" "$view_dir/objects" || return 1
  fi
  for entry in HEAD info logs packed-refs refs reftable; do
    if [ -e "$common_dir/$entry" ]; then
      system_command ln -s "$common_dir/$entry" "$view_dir/$entry" 2>/dev/null || true
    fi
  done
  system_command mkdir "$view_dir/worktrees" || return 1
  for entry in "$common_dir"/worktrees/*; do
    [ ! -d "$entry" ] || system_command ln -s "$entry" "$view_dir/worktrees/" 2>/dev/null || true
  done
  # Git looks for the main checkout's rebase and bisect state in the common directory. From 2.55 on it
  # takes a git directory other than the common one for a linked worktree, and looks under its name.
  if [ "$common_dir" = "$GIT_DIR" ]; then
    system_command ln -s "$GIT_DIR" "$view_dir/worktrees/" 2>/dev/null || true
    for entry in "$common_dir"/rebase-merge "$common_dir"/rebase-apply "$common_dir"/BISECT_*; do
      [ ! -e "$entry" ] || system_command ln -s "$entry" "$view_dir/" 2>/dev/null || true
    done
  fi
  if [ -f "$common_dir/shallow" ]; then
    system_command head -c 50000000 "$common_dir/shallow" >"$view_dir/shallow" || return 1
  fi
  return 0
}

# Locate the next real git executable on PATH after guard_dir.
real_git=''
passed_guard=''
other_entries=''
rest="$PATH:"
while [ -n "$rest" ]; do
  path_entry=\${rest%%:*}
  rest=\${rest#*:}
  if [ "$path_entry" = "$guard_dir" ]; then
    passed_guard=1
    continue
  fi
  other_entries="$other_entries:$path_entry"
  if [ -n "$passed_guard" ] && [ -z "$real_git" ] && [ -f "$path_entry/git" ] && [ -x "$path_entry/git" ]; then
    real_git="$path_entry/git"
  fi
done
if [ -z "$real_git" ]; then
  # If guard_dir was not on PATH (invoked by direct path), search remaining entries.
  rest="\${other_entries#?:}:"
  while [ -n "$rest" ]; do
    path_entry=\${rest%%:*}
    rest=\${rest#*:}
    if [ -n "$path_entry" ] && [ -f "$path_entry/git" ] && [ -x "$path_entry/git" ] && [ ! "$path_entry/git" -ef "$0" ]; then
      real_git="$path_entry/git"
      break
    fi
  done
fi
real_git=\${real_git:-$fallback_git}
PATH="\${other_entries#:}"
[ -n "$PATH" ] || PATH=/usr/bin:/bin

# Parse global git options preceding the subcommand.
git_call='"$real_git"'
option_count=0
has_value=''
skip_next=''
git_subcommand=''
for arg in "$@"; do
  prev_skip=$skip_next
  skip_next=''
  case "$has_value:$arg" in
    :--super-prefix)
      has_value=1
      skip_next=1
      ;;
    :-C|:-c|:--attr-source|:--config-env|:--git-dir|:--namespace|:--shallow-file|:--work-tree)
      has_value=1
      ;;
    :-h|:--help|:-v|:--version|:[!-]*)
      git_subcommand=$arg
      break
      ;;
    *)
      has_value=''
      ;;
  esac
  option_count=$((option_count + 1))
  case "$prev_skip:$arg" in
    1:*|:--super-prefix|:--super-prefix=*) ;;
    *) git_call="$git_call \\"\\\${$option_count}\\"" ;;
  esac
done

# Non-read subcommands pass straight through to the real git binary.
if ! is_read "$@"; then
  exec "$real_git" "$@"
fi

# Disarm repository-executable settings for all read-only operations.
unset GIT_EXTERNAL_DIFF
export GIT_PAGER=cat
export GIT_LFS_SKIP_SMUDGE=1
export GIT_PROTOCOL_FROM_USER=0
override_config "'core.fsmonitor=' 'core.hooksPath=/dev/null' 'gc.auto=0' 'maintenance.auto=false' 'help.autocorrect=0' 'protocol.ext.allow=never'"

# Subcommands that report real repository paths or only inspect git internals.
case "$git_subcommand:$*" in
  fsck:*|rev-parse:*|worktree:*) exec "$real_git" "$@";;
esac

# Already running inside a sanitized view (e.g., nested git invocation).
case "$GIT_COMMON_DIR" in
  */noa-git-view.??????) exec "$real_git" "$@";;
esac

# Resolve GIT_DIR and GIT_WORK_TREE safely with fsmonitor/hooks disarmed.
paths=$(eval "$git_call rev-parse --absolute-git-dir --// --show-toplevel --//" 2>/dev/null </dev/null)
paths=\${paths%?--//}
case "$paths" in
  /*--//?*)
    resolved_git_dir="\${paths%?--//*}"
    resolved_work_tree="\${paths#*--//?}"
    ;;
  /*)
    resolved_git_dir="\${paths%?--//}"
    resolved_work_tree=''
    ;;
  *)
    # Not inside a git repository (or --no-index): ensure no stray repo config is loaded.
    export GIT_OBJECT_DIRECTORY=/dev/null/none
    case "\${GIT_DIR+--git-dir}$*" in
      *--git-dir*|*--bare*) export GIT_COMMON_DIR=/dev/null/none;;
    esac
    exec "$real_git" "$@"
    ;;
esac

resolve_dir "$resolved_git_dir" && GIT_DIR=$resolved_dir || exit 128
export GIT_DIR
if [ -n "$resolved_work_tree" ]; then
  export GIT_WORK_TREE="$resolved_work_tree"
else
  export GIT_IMPLICIT_WORK_TREE=0
fi

# Reject symlinked index file as defense-in-depth.
if [ -L "$GIT_DIR/index" ]; then
  die "git refused: repository index is a symbolic link."
fi

view_parent="\${TMPDIR:-/tmp}"
[ -w /dev/shm ] && view_parent=/dev/shm
view_dir=$(system_command mktemp -d "$view_parent/noa-git-view.XXXXXX") ||
  die "git refused: could not create temporary view directory in $view_parent."
trap 'system_command rm -rf "$view_dir"' EXIT
trap 'kill $! 2>/dev/null; wait; exit 143' HUP INT QUIT TERM

if ! fill_view; then
  die "git refused: could not prepare sanitized repository view."
fi
warn_dropped_filters

# Preserve stdin across the backgrounded child (POSIX sh redirects background
# commands' stdin to /dev/null unless duplicated explicitly).
{ true 9<&0; } 2>/dev/null || exec </dev/null
exec 9<&0
GIT_COMMON_DIR="$view_dir" "$real_git" "$@" <&9 9<&- &
exec 9<&-
exec </dev/null 2>/dev/null
wait $!
code=$?
exit $code
`
}

let guardScripts: { dir: string; rm: string; git: string } | undefined

/** Writes a wrapper unless it is there unchanged: a command may have replaced it since. */
function ensureGuardFile(path: string, script: string | undefined): void {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (script !== undefined && stat?.isFile() && (stat.mode & 0o777) === 0o755 && readFileSync(path, 'utf8') === script) return
  if (stat) rmSync(path, { recursive: true, force: true })
  if (script === undefined) return
  writeFileSync(path, script, { mode: 0o755, flag: 'wx' })
  chmodSync(path, 0o755)
}

function ensureGuardFiles(guardDir: string): void {
  if (guardScripts?.dir !== guardDir) {
    guardScripts = { dir: guardDir, rm: buildRmGuardScript(guardDir, homedir()), git: buildGitGuardScript(guardDir, resolveFallbackGit()) }
  }
  ensureGuardFile(join(guardDir, 'rm'), isRmGuardEnabled() ? guardScripts.rm : undefined)
  ensureGuardFile(join(guardDir, 'git'), isGitGuardEnabled() ? guardScripts.git : undefined)
}

/**
 * Returns the process-scoped directory holding hardened `rm` and read-only `git`
 * PATH wrappers, creating it lazily on first shell execution.
 * Returns `undefined` on Windows or when both guards are disabled via env vars.
 */
export function getShellGuardDir(): string | undefined {
  if (getPlatform() === 'windows') return undefined
  if (!isRmGuardEnabled() && !isGitGuardEnabled()) return undefined

  try {
    // Also checked later on: a temp cleaner may have removed it, and its name is known by then.
    if (!cachedGuardDir || !isPrivateDir(cachedGuardDir)) cachedGuardDir = createGuardDir()
    ensureGuardFiles(cachedGuardDir)
    if (!cleanupRegistered) {
      cleanupRegistered = true
      registerCleanup(async () => {
        if (!cachedGuardDir) return
        try {
          rmSync(cachedGuardDir, { recursive: true, force: true })
        } catch {
          // Best-effort cleanup on exit.
        }
      })
    }
    return cachedGuardDir
  } catch (error) {
    logForDebugging(`Failed to initialize shell guard directory: ${error}`)
    return undefined
  }
}

/**
 * Prepends the shell guard directory to an env PATH value (avoiding duplicate prefixing).
 */
export function prependShellGuardPath(envPath: string | undefined): string | undefined {
  const guardDir = getShellGuardDir()
  if (!guardDir) return envPath
  if (!envPath) return guardDir
  const firstEntry = envPath.split(':')[0]
  if (firstEntry === guardDir) return envPath
  return `${guardDir}:${envPath}`
}

/**
 * Returns a POSIX shell command that puts the guard directory first on PATH.
 * Run after sourcing shell snapshots and session env scripts so snapshot PATH
 * assignments cannot push the guards behind system binaries.
 */
export function getShellGuardPathCommand(): string | null {
  const guardDir = getShellGuardDir()
  if (!guardDir) return null
  const quoted = quote([guardDir])
  return `case "$PATH:" in ${quoted}:*) ;; *) export PATH=${quoted}:"$PATH" ;; esac`
}

export function _resetShellGuardForTesting(): void {
  if (cachedGuardDir) {
    try {
      rmSync(cachedGuardDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup errors in test reset.
    }
  }
  cachedGuardDir = undefined
}
