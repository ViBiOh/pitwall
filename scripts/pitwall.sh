#!/usr/bin/env bash
# shellcheck disable=SC2153  # the settings are assigned by name in load_config
set -euo pipefail

CONFIG_KEYS=(DIR ROOT PROJECTS MODE EFFORT DEFAULT_HARNESS NAME SESSION ARGS ENV_DENY)
SETTING_NAMES=("${CONFIG_KEYS[@]}" NODE WAIT LAST FOLLOW)
CHECK=''
LENIENT=''
ENV_PROBLEM=''
DEFAULT_SESSION=pitwall
RESERVED_SESSION=default
SESSION_PATTERN='^[A-Za-z0-9_-]{1,32}$'
MIN_NODE_MAJOR=26
LOCAL_PORT=33063
LISTEN_FLAGS=(--port --url-port --socket)
LOGIN_MARKER='login link:'
FORWARD_PREFIX='laptop '
POLLS_PER_SECOND=5
POLL_INTERVAL=0.2
TMUX_LABEL_PREFIX=pw-
TAG_OPTION='@pitwall'
KEEP_PREFIX=PITWALL_KEEP_
STATE_APP_DIR=pitwall
STATE_INSTANCES_DIR=instances
SDK_PACKAGE='node_modules/@anthropic-ai/claude-agent-sdk/package.json'
CREDENTIALS_FILE='.credentials.json'
KEYCHAIN_SERVICE='Claude Code-credentials'
# The pane shell expands $PITWALL_SELF, so the path of the checkout needs no quoting here.
# shellcheck disable=SC2016
PANE_COMMAND='exec bash "$PITWALL_SELF" serve'
# Inline, because it must run on a node too old to parse the other scripts.
NODE_VERSION_SCRIPT='process.stdout.write(process.versions.node)'
STRIPPED_PATTERN='^-u [A-Za-z_][A-Za-z0-9_]*( -u [A-Za-z_][A-Za-z0-9_]*)*$'

CHECKOUT="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
SELF="$CHECKOUT/scripts/pitwall.sh"
STRIPPED_ENV_JS="$CHECKOUT/scripts/stripped-env.js"
SDK_BINARY_JS="$CHECKOUT/scripts/sdk-binary.js"
SERVER_JS="$CHECKOUT/bin/pitwall.js"
ENV_FILE="$CHECKOUT/.env"
ENV_EXAMPLE="$CHECKOUT/.env.example"

die() {
  printf '%s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
usage: scripts/pitwall.sh <command>   or   make <command>

commands:
  start     start the server in tmux and print the login URL
  stop      stop the server
  restart   stop, then start
  status    show whether the server runs, its pid, tmux server, socket and log, and how to stop it
  url       print the login URL
  logs      print the end of the server log
  attach    attach to the tmux session (detach with Ctrl-b d)
  doctor    check node, tmux, the install, the Claude Code sign in, the state directory, the
            settings and pi (optional); one line per check, exit status 1 when one fails
  init      create .env from .env.example, every line commented out; an existing .env is kept
            (with --ask, then ask the questions of config when it created .env in a terminal)
  config    ask for ROOT, PROJECTS, whether the browser runs on this machine and, when pi is
            installed, DEFAULT_HARNESS, and save the answers in .env; Enter keeps the value shown,
            every other line of .env is kept
  help      print this text

make only:
  install   npm ci, then init --ask, then doctor
  check     format check, lint, shell lint, typecheck and tests (npm run check)

settings, taken from make VAR=value (or the options and PW_<NAME> variables below), then from .env,
then the defaults. Variables of your shell are never read:
  DIR              directory offered for new sessions (default: ROOT, else $HOME)
  ROOT             sessions may only run inside it (default: $HOME, which start warns about)
  PROJECTS         favorite directories, separated by spaces
                   (DIR, ROOT and PROJECTS take absolute paths or ~/paths, never relative ones)
  MODE             default permission mode
  EFFORT           default effort level
  DEFAULT_HARNESS  claude or pi, selected in advance for new sessions (default: none, the page asks)
  NAME             server name shown in the UI
  SESSION          run another server: own tmux server, socket, token and log
                   (1 to 32 letters, digits, dashes or underscores, not "default"; default: pitwall)
  ARGS             any other pitwall flags, for example --url-port 33045
  ENV_DENY         variables no agent gets, separated by commas, for example AWS_SECRET_ACCESS_KEY

settings that .env does not take:
  NODE             node 26 or newer (default: node)
  WAIT             seconds start and stop wait for the server (default: 30)
  LAST             lines printed by logs (default: 200)
  FOLLOW           1 makes logs follow the file

Run directly, give a setting as an option (--dir /srv --projects "a b" --last 50, or --name=x)
or as a variable named PW_<NAME> (PW_DIR=/srv). make passes its own VAR=value that way, exactly as
typed. Use the same settings for every command of a server. status --check exits with 3 when the
server is not running, and status alone always exits with 0.

The server runs in its own tmux server, named pw-<SESSION> (tmux -L pw-<SESSION>), tagged with
this checkout. A tmux server of that name without the tag, or with another checkout's tag, is
never stopped, killed or attached to.
EOF
}

trim() {
  local text="$1"
  text="${text#"${text%%[![:space:]]*}"}"
  text="${text%"${text##*[![:space:]]}"}"
  printf '%s' "$text"
}

is_config_key() {
  local key
  for key in "${CONFIG_KEYS[@]}"; do
    if [[ "$1" == "$key" ]]; then
      return 0
    fi
  done
  return 1
}

# Prints the value without its quotes, or on failure what is wrong with it.
unquote() {
  local value="$1" quote inner
  case "$value" in
    \"* | \'*)
      quote="${value:0:1}"
      if [[ "${#value}" -lt 2 || "${value: -1}" != "$quote" ]]; then
        printf '.env line %s: missing closing %s' "$2" "$quote"
        return 1
      fi
      inner="${value:1:${#value}-2}"
      if [[ "$inner" == *"$quote"* ]]; then
        printf '.env line %s: unexpected %s inside a quoted value' "$2" "$quote"
        return 1
      fi
      value="$inner"
      ;;
  esac
  printf '%s' "$value"
}

# A problem in .env stops the command, except in a lenient load, which keeps the problems of the
# lines it skips in ENV_PROBLEM.
env_error() {
  if [[ -z "$LENIENT" ]]; then
    die "$1"
  fi
  ENV_PROBLEM+="${ENV_PROBLEM:+; }$1"
}

load_env_line() {
  local line number="$2" key value
  line="$(trim "${1%$'\r'}")"
  if [[ -z "$line" || "$line" == '#'* ]]; then
    return 0
  fi
  if [[ "$line" != *=* ]]; then
    env_error ".env line $number: expected KEY=VALUE"
    return 0
  fi
  key="$(trim "${line%%=*}")"
  if ! is_config_key "$key"; then
    env_error ".env line $number: unknown key $(printf '%q' "$key"); the keys are ${CONFIG_KEYS[*]}"
    return 0
  fi
  if ! value="$(unquote "$(trim "${line#*=}")" "$number")"; then
    env_error "$value"
    return 0
  fi
  if [[ "$GIVEN" != *" $key "* ]]; then
    printf -v "$key" '%s' "$value"
  fi
}

# The file is parsed, never sourced: nothing in it can run code or expand a variable.
load_env_file() {
  local line number=0
  if [[ ! -e "$ENV_FILE" ]]; then
    return 0
  fi
  if [[ ! -f "$ENV_FILE" || ! -r "$ENV_FILE" ]]; then
    env_error ".env is not a readable file: $ENV_FILE"
    return 0
  fi
  while IFS= read -r line; do
    number=$((number + 1))
    load_env_line "$line" "$number"
  done < <(cat -- "$ENV_FILE"; printf '\n')
}

set_default() {
  if [[ -z "${!1+set}" ]]; then
    printf -v "$1" '%s' "$2"
  fi
}

# load_config unsets the setting names, which removes them from the environment of every program
# this script starts. The values the user exported go in PITWALL_KEEP_<NAME> instead, which the
# tmux pane carries to cmd_serve, where restore_user_environment gives them back to the server.
keep_user_environment() {
  local name
  for name in "${SETTING_NAMES[@]}"; do
    if [[ -n "${!name+set}" ]]; then
      export "$KEEP_PREFIX$name=${!name}"
    fi
  done
}

restore_user_environment() {
  local name kept
  for name in "${SETTING_NAMES[@]}"; do
    kept="$KEEP_PREFIX$name"
    if [[ -n "${!kept+set}" ]]; then
      export "$name=${!kept}"
      unset "$kept"
    fi
  done
}

# The names are too generic to trust (NAME and PROJECTS are set in many shells), so a variable
# of the shell is dropped. Only PW_<NAME> counts, even when empty; it beats .env, which beats
# the default.
load_config() {
  local name given
  for name in "${SETTING_NAMES[@]}"; do
    unset "$name"
  done
  GIVEN=' '
  for name in "${SETTING_NAMES[@]}"; do
    given="PW_$name"
    if [[ -n "${!given+set}" ]]; then
      printf -v "$name" '%s' "${!given}"
      GIVEN+="$name "
    fi
  done
  load_env_file
  for name in "${CONFIG_KEYS[@]}"; do
    set_default "$name" ''
  done
  # An empty SESSION in .env means the default; one given empty on the command line is refused.
  if [[ "$GIVEN" != *' SESSION '* && -z "$SESSION" ]]; then
    SESSION="$DEFAULT_SESSION"
  fi
  set_default NODE node
  set_default WAIT 30
  set_default LAST 200
  set_default FOLLOW ''
}

# The lines of .env that parse still apply and the others are skipped, so a typo does not keep
# stop, status, logs and attach from finding the server. doctor reports the problems as findings
# (argument "report"), the other commands warn.
load_config_lenient() {
  LENIENT=1
  ENV_PROBLEM=''
  load_config
  LENIENT=''
  if [[ -n "$ENV_PROBLEM" && "${1:-}" != report ]]; then
    echo "warning: $ENV_PROBLEM; the lines with a problem are ignored" >&2
  fi
}

# Prints what is wrong with SESSION and fails, or prints nothing.
session_problem() {
  if [[ ! "$SESSION" =~ $SESSION_PATTERN ]]; then
    printf 'SESSION must be 1 to 32 letters, digits, dashes or underscores'
    return 1
  fi
  if [[ "$SESSION" == "$RESERVED_SESSION" ]]; then
    printf 'SESSION %s is reserved, it is the name tmux gives its own server; use another name' "$RESERVED_SESSION"
    return 1
  fi
}

check_session() {
  local problem
  if ! problem="$(session_problem)"; then
    die "$problem"
  fi
}

check_wait() {
  local pattern='^[1-9][0-9]*$'
  if [[ ! "$WAIT" =~ $pattern ]]; then
    die 'WAIT must be a whole number of seconds, at least 1'
  fi
  if [[ "${#WAIT}" -gt 4 ]]; then
    die 'WAIT must be at most 9999 seconds'
  fi
}

check_last() {
  local pattern='^[0-9]{1,9}$'
  if [[ ! "$LAST" =~ $pattern ]]; then
    die 'LAST must be a number of lines'
  fi
}

check_follow() {
  if [[ -n "$FOLLOW" && "$FOLLOW" != 1 ]]; then
    die 'FOLLOW must be empty or 1'
  fi
}

# Prints the version NODE reports, and fails when it reports none.
node_version() {
  local version pattern='^[0-9]+(\.[0-9]+)*$'
  if ! version="$("$NODE" -e "$NODE_VERSION_SCRIPT" 2>/dev/null)"; then
    return 1
  fi
  if [[ ! "$version" =~ $pattern ]]; then
    return 1
  fi
  printf '%s' "$version"
}

# Prints what is wrong with NODE and fails, or prints nothing.
node_problem() {
  local version
  if ! command -v -- "$NODE" >/dev/null 2>&1; then
    printf 'NODE %s was not found; set NODE=<path to node %s or newer>' "$NODE" "$MIN_NODE_MAJOR"
    return 1
  fi
  if ! version="$(node_version)"; then
    printf 'NODE %s did not report a version; set NODE=<path to node %s or newer>' "$NODE" "$MIN_NODE_MAJOR"
    return 1
  fi
  if [[ "$((10#${version%%.*}))" -lt "$MIN_NODE_MAJOR" ]]; then
    printf 'node %s is too old, pitwall needs node >=%s (package.json engines); set NODE=<path to node %s or newer>' \
      "$version" "$MIN_NODE_MAJOR" "$MIN_NODE_MAJOR"
    return 1
  fi
}

check_node() {
  local problem
  if ! problem="$(node_problem)"; then
    die "$problem"
  fi
}

check_tmux() {
  if ! command -v tmux >/dev/null 2>&1; then
    die 'tmux is required; without it run "node bin/pitwall.js" in a terminal'
  fi
}

# Prints the path $1 of the setting $2 with a leading ~ replaced by HOME. The server runs in the
# checkout, not where make was run, so a relative path would mean two things: it is refused.
expand_home() {
  local rest
  # shellcheck disable=SC2088  # the literal ~ is what the value starts with
  case "$1" in
    '~' | '~/'*)
      if [[ -z "${HOME:-}" ]]; then
        printf 'HOME is not set; use an absolute path for %s instead of ~' "$2"
        return 1
      fi
      rest="${1:1}"
      printf '%s%s' "$HOME" "$rest"
      ;;
    '' | /*)
      printf '%s' "$1"
      ;;
    *)
      printf "%s must be an absolute path or start with ~, not '%s'" "$2" "$1"
      return 1
      ;;
  esac
}

# Sets RESOLVED_ROOT (empty when ROOT is not set), EFFECTIVE_ROOT (ROOT, else the home directory)
# and RESOLVED_DIR (DIR, else ROOT, else the home directory), with the leading ~ expanded. A value
# it refuses leaves the reason in DIRECTORY_PROBLEM and fails.
resolve_directories() {
  local dir root
  if ! dir="$(expand_home "$DIR" DIR)"; then
    DIRECTORY_PROBLEM="$dir"
    return 1
  fi
  if ! root="$(expand_home "$ROOT" ROOT)"; then
    DIRECTORY_PROBLEM="$root"
    return 1
  fi
  RESOLVED_ROOT="$root"
  EFFECTIVE_ROOT="${root:-${HOME:-}}"
  RESOLVED_DIR="${dir:-$EFFECTIVE_ROOT}"
}

# True for the home directory, with or without a trailing slash.
is_home() {
  if [[ -z "${HOME:-}" ]]; then
    return 1
  fi
  if [[ "${1%/}" == "${HOME%/}" ]]; then
    return 0
  fi
  return 1
}

# Splits the text $2 on blanks and newlines into the array named $1, without any globbing. -d ''
# reads past newlines, and fails at the end of the input, which is how it always ends.
split_words() {
  IFS=$' \t\n' read -r -d '' -a "$1" <<<"$2" || true
}

# Appends the words of $2 to SERVER_ARGS, each one glued to the prefix $1.
add_words() {
  local word
  local -a words
  split_words words "$2"
  for word in ${words[@]+"${words[@]}"}; do
    SERVER_ARGS+=("$1$word")
  done
}

# The main server (SESSION left at its default) uses the default state directory; any other
# SESSION gets one of its own, so two servers never share a socket, token or log.
build_server_args() {
  local word problem
  local -a words
  if ! resolve_directories; then
    die "$DIRECTORY_PROBLEM"
  fi
  if [[ -z "$RESOLVED_DIR" ]]; then
    die 'HOME is not set; set DIR in .env'
  fi
  split_words words "$PROJECTS"
  for word in ${words[@]+"${words[@]}"}; do
    if ! problem="$(expand_home "$word" PROJECTS)"; then
      die "$problem"
    fi
  done
  # --flag=value, so that a value that starts with a dash is never taken for a flag
  SERVER_ARGS=("--cwd=$RESOLVED_DIR")
  if [[ -n "$RESOLVED_ROOT" ]]; then
    SERVER_ARGS+=("--root=$RESOLVED_ROOT")
  fi
  if [[ -n "$MODE" ]]; then
    SERVER_ARGS+=("--permission-mode=$MODE")
  fi
  if [[ -n "$EFFORT" ]]; then
    SERVER_ARGS+=("--effort=$EFFORT")
  fi
  if [[ -n "$DEFAULT_HARNESS" ]]; then
    SERVER_ARGS+=("--default-harness=$DEFAULT_HARNESS")
  fi
  if [[ -n "$NAME" ]]; then
    SERVER_ARGS+=("--name=$NAME")
  fi
  if [[ "$SESSION" != "$DEFAULT_SESSION" ]]; then
    SERVER_ARGS+=("--instance=$SESSION")
  fi
  if [[ -n "$ENV_DENY" ]]; then
    SERVER_ARGS+=("--env-deny=$ENV_DENY")
  fi
  add_words --project= "$PROJECTS"
  add_words '' "$ARGS"
}

warn_broad_root() {
  if ! resolve_directories; then
    die "$DIRECTORY_PROBLEM"
  fi
  if is_home "$EFFECTIVE_ROOT"; then
    echo 'warning: ROOT is your home directory; narrow ROOT in .env' >&2
  fi
}

tmux_label() {
  printf '%s%s' "$TMUX_LABEL_PREFIX" "$SESSION"
}

# A tmux server of its own per session: it inherits the whole environment of this shell, so
# nothing has to be passed on a command line where ps could show it.
tmux_session() {
  tmux -L "$(tmux_label)" "$@"
}

# What the tag of a server this script started holds.
tag_value() {
  printf 'checkout=%s session=%s' "$CHECKOUT" "$SESSION"
}

# Sets TAG_STATE to none (no tmux server answers under the label), ours (it carries this checkout's
# tag), untagged or foreign (a server this script did not start), and TAG_FOUND to the tag it
# holds. The script only stops, kills or attaches to a server that is ours.
read_tag() {
  TAG_STATE=none
  TAG_FOUND=''
  if ! command -v tmux >/dev/null 2>&1; then
    return 0
  fi
  # Only a missing server makes show-option fail; a tag that was never set prints nothing.
  if ! TAG_FOUND="$(tmux_session show-option -gqv "$TAG_OPTION" 2>/dev/null)"; then
    TAG_FOUND=''
    return 0
  fi
  if [[ -z "$TAG_FOUND" ]]; then
    TAG_STATE=untagged
  elif [[ "$TAG_FOUND" == "$(tag_value)" ]]; then
    TAG_STATE=ours
  else
    TAG_STATE=foreign
  fi
}

# A tag is text from another program, so what could move a terminal cursor is replaced.
printable_tag() {
  printf '%s' "${TAG_FOUND//[![:print:]]/?}"
}

refuse_unowned() {
  local label
  label="$(tmux_label)"
  case "$TAG_STATE" in
    untagged)
      die "tmux server '$label' exists but pitwall did not start it (it has no $TAG_OPTION tag); refusing to touch it. If it is yours, stop it with: tmux -L $label kill-server"
      ;;
    foreign)
      die "tmux server '$label' was started for another pitwall ($TAG_OPTION is $(printable_tag)); refusing to touch it. Give this checkout another SESSION"
      ;;
  esac
}

pane_field() {
  local output
  output="$(tmux_session list-panes -t "$SESSION" -F "#{$1}" 2>/dev/null)"
  printf '%s\n' "${output%%$'\n'*}"
}

# A live pane is not enough: something else, like a shell a tmux plugin restored, can hold it. The
# pane execs the server, so it runs the server only when its pid is the one the pid file names.
# Needs read_server_info first.
pane_runs_server() {
  if [[ "$(pane_field pane_dead)" == 1 || -z "$INFO_PID" ]]; then
    return 1
  fi
  [[ "$(pane_field pane_pid)" == "$INFO_PID" ]]
}

# The server writes its pid file only once it listens, so a pane that was just started has none
# yet. It is booting when its process is alive, is the script or the server of this checkout, and
# the pid file names no server. Needs read_tag and read_server_info first.
pane_is_booting() {
  local pid args
  if [[ "$TAG_STATE" != ours || -n "$INFO_PID" ]]; then
    return 1
  fi
  if [[ "$(pane_field pane_dead)" == 1 ]]; then
    return 1
  fi
  pid="$(pane_field pane_pid)"
  if [[ ! "$pid" =~ ^[0-9]+$ ]] || ! kill -0 "$pid" 2>/dev/null; then
    return 1
  fi
  if ! args="$(ps -o args= -p "$pid" 2>/dev/null)"; then
    return 1
  fi
  [[ "$args" == *"$SELF"* || "$args" == *"$SERVER_JS"* ]]
}

# Runs the command given as arguments every POLL_INTERVAL until it succeeds, for at most WAIT
# seconds. A status of 2 or more from the command gives up at once. Fails without success.
poll_until() {
  local tries=$((WAIT * POLLS_PER_SECOND)) status=0
  while [[ "$tries" -gt 0 ]]; do
    "$@" || status=$?
    if [[ "$status" -eq 0 ]]; then
      return 0
    fi
    if [[ "$status" -ge 2 ]]; then
      return 1
    fi
    status=0
    sleep "$POLL_INTERVAL"
    tries=$((tries - 1))
  done
  return 1
}

# Succeeds once the server is no longer booting; looks at the pid file again when it still is.
boot_finished() {
  if ! pane_is_booting; then
    return 0
  fi
  read_server_info
  return 1
}

# Waits, for at most WAIT seconds, until the booting server has written its pid file.
wait_for_boot() {
  poll_until boot_finished || true
}

print_url() {
  build_server_args
  "$NODE" "$SERVER_JS" url "${SERVER_ARGS[@]}"
}

# The settings a command needs again to reach this server, as the commands of make spell them.
session_suffix() {
  if [[ "$SESSION" != "$DEFAULT_SESSION" ]]; then
    printf ' SESSION=%s' "$SESSION"
  fi
}

print_where() {
  local suffix label
  suffix="$(session_suffix)"
  label="$(tmux_label)"
  echo "running in tmux server '$label' (it is not in \"tmux ls\"; use \"tmux -L $label ls\")"
  echo "make attach$suffix · make stop$suffix · make status$suffix"
}

# Sets the INFO_ variables from the status lines of the server CLI: where it listens and logs,
# and the pid its pid file names when that process is this checkout's server.
read_server_info() {
  local output line
  INFO_LISTEN='' INFO_LOGFILE='' INFO_PIDFILE='' INFO_PID='' INFO_STALE=''
  build_server_args
  output="$("$NODE" "$SERVER_JS" status "${SERVER_ARGS[@]}")"
  while IFS= read -r line; do
    case "${line%% *}" in
      listen) INFO_LISTEN="${line#* }" ;;
      logfile) INFO_LOGFILE="${line#* }" ;;
      pidfile) INFO_PIDFILE="${line#* }" ;;
      pid) INFO_PID="${line#* }" ;;
      stale) INFO_STALE="${line#* }" ;;
    esac
  done <<<"$output"
}

stripped_env_flags() {
  local listing
  if ! listing="$("$NODE" "$STRIPPED_ENV_JS")"; then
    die 'could not list the Claude Code variables to leave out of the server environment'
  fi
  if [[ ! "$listing" =~ $STRIPPED_PATTERN ]]; then
    die 'the list of variables to leave out of the server environment is empty or malformed'
  fi
  printf '%s' "$listing"
}

start_pane() {
  local flags
  local -a stripped
  flags="$(stripped_env_flags)"
  split_words stripped "$flags"
  # -f /dev/null: the user's tmux.conf can load plugins such as tmux-continuum, which restore a
  # saved session over the pane and leave a shell where the server should run.
  # The tag comes first, in the same tmux invocation, so that a start or stop that runs at the same
  # time finds a tagged server as early as possible.
  if ! env -u TMUX -u TMUX_PANE "${stripped[@]}" PITWALL_SELF="$SELF" \
    tmux -L "$(tmux_label)" -f /dev/null new-session -d -s "$SESSION" -c "$CHECKOUT" "$PANE_COMMAND" \; \
    set-option -g "$TAG_OPTION" "$(tag_value)" \; \
    set-option -g remain-on-exit on; then
    die "could not start tmux; if SESSION $SESSION is already starting, another start may be running"
  fi
}

# Keeps what the pane shows in PANE_TEXT. Gives up (status 2) once the pane has died.
login_printed() {
  if ! PANE_TEXT="$(tmux_session capture-pane -p -J -S - -t "$SESSION" 2>/dev/null)"; then
    PANE_TEXT=''
  fi
  if grep -q "^$LOGIN_MARKER" <<<"$PANE_TEXT"; then
    sed -n "/^$FORWARD_PREFIX/p" <<<"$PANE_TEXT"
    print_url
    return 0
  fi
  if [[ "$(pane_field pane_dead)" == 1 ]]; then
    return 2
  fi
  return 1
}

wait_for_login() {
  PANE_TEXT=''
  if poll_until login_printed; then
    return 0
  fi
  echo 'pitwall did not start; its output was:' >&2
  printf '%s\n' "$PANE_TEXT" >&2
  read_tag
  if [[ "$TAG_STATE" == ours ]]; then
    tmux_session kill-server
  fi
  return 1
}

# A pid that is gone is what stop wants, so a failed signal only counts when the process is still
# there.
signal_process() {
  if kill "-$1" "$2" 2>/dev/null; then
    return 0
  fi
  if kill -0 "$2" 2>/dev/null; then
    die "could not send $1 to pid $2"
  fi
}

process_gone() {
  ! kill -0 "$1" 2>/dev/null
}

terminate() {
  local pid="$1"
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    die 'could not read the server pid from tmux'
  fi
  signal_process TERM "$pid"
  if poll_until process_gone "$pid"; then
    return 0
  fi
  echo 'pitwall ignored SIGTERM; killing it' >&2
  signal_process KILL "$pid"
}

cmd_start() {
  check_session
  check_wait
  check_node
  check_tmux
  # settings the server cannot start with are refused before tmux is touched
  build_server_args
  read_tag
  refuse_unowned
  if [[ "$TAG_STATE" == ours ]]; then
    read_server_info
    wait_for_boot
    if pane_runs_server; then
      echo 'pitwall is already running'
      print_url
      print_where
      return 0
    fi
    tmux_session kill-server
  fi
  warn_broad_root
  start_pane
  wait_for_login
  print_where
}

# For a server that tmux no longer knows about: only the process its pid file names, and only
# when that process runs this checkout's server, is ever signalled.
stop_without_tmux() {
  check_node
  read_server_info
  if [[ -z "$INFO_PID" ]]; then
    if [[ -n "$INFO_STALE" ]]; then
      echo "ignoring $INFO_PIDFILE: pid $INFO_STALE is not a pitwall server"
    fi
    echo 'pitwall is not running'
    return 0
  fi
  echo "no tmux session '$SESSION'; stopping pid $INFO_PID, named by $INFO_PIDFILE"
  terminate "$INFO_PID"
  echo "pitwall stopped (pid $INFO_PID)"
}

cmd_stop() {
  check_session
  check_wait
  read_tag
  refuse_unowned
  if [[ "$TAG_STATE" != ours ]]; then
    stop_without_tmux
    return 0
  fi
  if [[ "$(pane_field pane_dead)" == 1 ]]; then
    tmux_session kill-server
    echo 'the pitwall pane had already exited; removed the tmux server'
    return 0
  fi
  terminate "$(pane_field pane_pid)"
  tmux_session kill-server
  echo 'pitwall stopped'
}

cmd_restart() {
  check_node
  check_tmux
  # settings the server cannot start with are refused before the running one is stopped
  build_server_args
  cmd_stop
  cmd_start
}

status_row() {
  printf '  %-7s %s\n' "$1" "$2"
}

status_tag_row() {
  local label
  label="$(tmux_label)"
  case "$TAG_STATE" in
    ours) status_row tag ours ;;
    untagged) status_row tag "untagged, tmux server '$label' was not started by pitwall and is left alone" ;;
    foreign) status_row tag "foreign, tmux server '$label' was started for $(printable_tag) and is left alone" ;;
  esac
}

status_tmux_rows() {
  local label suffix
  label="$(tmux_label)"
  suffix="$(session_suffix)"
  case "$TAG_STATE" in
    ours)
      status_row tmux "server '$label', session '$SESSION' (tmux -L $label; a plain \"tmux ls\" does not list it)"
      status_tag_row
      status_row attach "tmux -L $label attach -t $SESSION    (or make attach$suffix)"
      ;;
    none)
      status_row tmux 'none, the server was not started in tmux by this script'
      ;;
    *)
      status_row tmux "none that this script owns, the server is not in tmux '$label'"
      status_tag_row
      ;;
  esac
}

status_pane_row() {
  if [[ "$TAG_STATE" != ours || "$(pane_field pane_dead)" == 1 ]] || pane_runs_server; then
    return 0
  fi
  if pane_is_booting; then
    status_row pane "pid $(pane_field pane_pid) is starting the server, which has not written its pid file yet"
    return 0
  fi
  status_row pane "pid $(pane_field pane_pid) holds the tmux session, not the server (make start$(session_suffix) replaces it)"
}

cmd_status() {
  local pid suffix
  check_session
  check_node
  read_server_info
  read_tag
  suffix="$(session_suffix)"
  pid="$INFO_PID"
  if [[ -z "$pid" ]]; then
    if pane_is_booting; then
      echo 'pitwall is starting'
    else
      echo 'pitwall is not running'
    fi
    if [[ -n "$INFO_STALE" ]]; then
      status_row pidfile "$INFO_PIDFILE names pid $INFO_STALE, which is not a pitwall server (ignored)"
    fi
    status_pane_row
    if [[ "$TAG_STATE" != none ]]; then
      status_tag_row
    fi
    status_row start "make start$suffix"
    if [[ -n "$CHECK" ]]; then
      return 3
    fi
    return 0
  fi
  echo 'pitwall is running'
  status_row pid "$pid"
  status_pane_row
  status_tmux_rows
  status_row socket "$INFO_LISTEN"
  status_row log "$INFO_LOGFILE"
  status_row stop "make stop$suffix"
  if [[ "$TAG_STATE" == ours ]]; then
    status_row kill "kill -9 $pid; tmux -L $(tmux_label) kill-server"
  else
    status_row kill "kill -9 $pid"
  fi
}

cmd_url() {
  check_session
  check_node
  print_url
}

cmd_logs() {
  local file
  check_session
  check_last
  check_follow
  check_node
  build_server_args
  file="$("$NODE" "$SERVER_JS" logfile "${SERVER_ARGS[@]}")"
  if [[ -z "$file" ]]; then
    exit 1
  fi
  if [[ -n "$FOLLOW" ]]; then
    exec tail -n "$LAST" -F -- "$file"
  fi
  exec tail -n "$LAST" -- "$file"
}

cmd_attach() {
  check_session
  check_tmux
  read_tag
  refuse_unowned
  exec env -u TMUX -u TMUX_PANE tmux -L "$(tmux_label)" attach -t "$SESSION"
}

# Runs in the tmux pane. exec makes the pane pid the server pid, and the settings of this script
# are removed from the environment so that the programs the server starts never see them; the
# variables of the same names that the user exported come back.
cmd_serve() {
  local node name
  check_session
  check_node
  build_server_args
  node="$NODE"
  # make exports its own state, which would leak "make VAR=..." settings into every session and
  # make nested make calls print "Entering directory".
  unset PITWALL_SELF GIVEN "${SETTING_NAMES[@]}" MAKEFLAGS MFLAGS MAKELEVEL MAKEOVERRIDES \
    MAKE_TERMOUT MAKE_TERMERR
  for name in "${SETTING_NAMES[@]}"; do
    unset "PW_$name"
  done
  restore_user_environment
  exec "$node" "$SERVER_JS" "${SERVER_ARGS[@]}"
}

DOCTOR_FAILURES=0
NODE_USABLE=''
SESSION_VALID=''
DOCTOR_GREEN=''
DOCTOR_RED=''
DOCTOR_YELLOW=''
DOCTOR_RESET=''

# Escape codes would garble a pipe, a log file or a dumb terminal, and https://no-color.org asks
# for none when NO_COLOR is set to anything.
doctor_colors() {
  if [[ ! -t 1 || -n "${NO_COLOR:-}" || "${TERM:-dumb}" == dumb ]]; then
    return 0
  fi
  DOCTOR_GREEN=$'\033[32m'
  DOCTOR_RED=$'\033[31m'
  DOCTOR_YELLOW=$'\033[33m'
  DOCTOR_RESET=$'\033[0m'
}

doctor_ok() {
  printf '%s✓%s %s\n' "$DOCTOR_GREEN" "$DOCTOR_RESET" "$1"
}

doctor_bad() {
  printf '%s✗ %s%s\n' "$DOCTOR_RED" "$1" "$DOCTOR_RESET"
  DOCTOR_FAILURES=$((DOCTOR_FAILURES + 1))
}

doctor_note() {
  printf '%s! %s%s\n' "$DOCTOR_YELLOW" "$1" "$DOCTOR_RESET"
}

doctor_node() {
  local problem
  if ! problem="$(node_problem)"; then
    doctor_bad "node: $problem"
    return 0
  fi
  NODE_USABLE=1
  doctor_ok "node $(node_version)"
}

doctor_tmux() {
  local path
  if ! path="$(command -v tmux)"; then
    doctor_bad 'tmux: not found; fix: install tmux (without it run "node bin/pitwall.js" in a terminal)'
    return 0
  fi
  doctor_ok "tmux $path"
}

doctor_dependencies() {
  if [[ ! -f "$CHECKOUT/$SDK_PACKAGE" ]]; then
    doctor_bad 'dependencies: node_modules has no @anthropic-ai/claude-agent-sdk; fix: npm ci'
    return 0
  fi
  doctor_ok 'dependencies installed in node_modules'
}

doctor_sdk_binary() {
  local listing platform match=''
  if [[ -z "$NODE_USABLE" ]]; then
    doctor_bad 'Claude Code binary: cannot look for it without a working node; fix: the node problem above'
    return 0
  fi
  # Prints platform-arch, then the SDK package that holds a binary this machine can run, if any.
  if ! listing="$("$NODE" "$SDK_BINARY_JS" "$CHECKOUT" 2>/dev/null)"; then
    doctor_bad 'Claude Code binary: could not look in node_modules; fix: npm ci'
    return 0
  fi
  platform="${listing%%$'\n'*}"
  if [[ "$listing" == *$'\n'* ]]; then
    match="${listing#*$'\n'}"
  fi
  if [[ -z "$match" ]]; then
    doctor_bad "Claude Code binary: no @anthropic-ai/claude-agent-sdk package for $platform with a binary in node_modules; fix: npm ci (not with --omit=optional)"
    return 0
  fi
  doctor_ok "Claude Code binary $match"
}

# Prints where a Claude Code sign in was found, from what exists, never from its content.
signin_source() {
  local dir="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}"
  if [[ -f "$dir/$CREDENTIALS_FILE" ]]; then
    printf '%s in %s' "$CREDENTIALS_FILE" "$dir"
  elif [[ "$(uname -s)" == Darwin ]] && security find-generic-password -s "$KEYCHAIN_SERVICE" >/dev/null 2>&1; then
    printf 'the macOS keychain item %s' "$KEYCHAIN_SERVICE"
  elif [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
    printf 'ANTHROPIC_API_KEY is set'
  elif [[ -n "${CLAUDE_CODE_OAUTH_TOKEN:-}" ]]; then
    printf 'CLAUDE_CODE_OAUTH_TOKEN is set'
  else
    return 1
  fi
}

# A helper command is a sign in that doctor cannot judge without running it, which it never does.
signin_helper() {
  local dir="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}"
  if [[ -f "$dir/settings.json" ]] && grep -Eq '"apiKeyHelper"[[:space:]]*:[[:space:]]*"[^"]' "$dir/settings.json" 2>/dev/null; then
    printf '%s/settings.json' "$dir"
  else
    return 1
  fi
}

doctor_signin() {
  local found
  if found="$(signin_source)"; then
    doctor_ok "Claude Code sign in: $found"
    return 0
  fi
  if found="$(signin_helper)"; then
    doctor_note "Claude Code sign in: apiKeyHelper in $found, not run here, so not checked; run \`claude -p hi\` to see whether it works"
    return 0
  fi
  if command -v claude >/dev/null 2>&1; then
    doctor_note "Claude Code sign in: could not verify, run \`claude -p hi\` to see whether it works"
    return 0
  fi
  doctor_bad 'Claude Code sign in: none found; fix: run claude once and sign in, or set ANTHROPIC_API_KEY'
}

# The directory the server keeps its socket, token and log in, by the rule of the server.
state_dir() {
  local base="${XDG_STATE_HOME:-}"
  if [[ "$base" != /* ]]; then
    if [[ -z "${HOME:-}" ]]; then
      return 1
    fi
    base="$HOME/.local/state"
  fi
  base="${base%/}/$STATE_APP_DIR"
  if [[ "$SESSION" != "$DEFAULT_SESSION" ]]; then
    base+="/$STATE_INSTANCES_DIR/$SESSION"
  fi
  printf '%s' "$base"
}

# A Unix socket path has to fit in sockaddr_un, 104 bytes on macOS and 108 on Linux, both with
# the terminating NUL.
socket_path_limit() {
  if [[ "$(uname -s)" == Darwin ]]; then
    echo 103
  else
    echo 107
  fi
}

# wc counts bytes in every bash version, where ${#1} under LC_ALL=C crashes bash 3.2. BSD wc pads
# its count with spaces.
byte_length() {
  local count
  count="$(printf '%s' "$1" | LC_ALL=C wc -c)"
  printf '%s' "${count//[[:space:]]/}"
}

doctor_state_dir() {
  local dir="$1" parent listing mode owner
  if [[ -L "$dir" ]]; then
    doctor_bad "state directory $dir is a symbolic link; fix: remove it, the server makes a directory"
    return 0
  fi
  if [[ -e "$dir" && ! -d "$dir" ]]; then
    doctor_bad "state directory $dir is not a directory; fix: remove it"
    return 0
  fi
  if [[ ! -e "$dir" ]]; then
    parent="${dir%/*}"
    while [[ -n "$parent" && ! -d "$parent" ]]; do
      parent="${parent%/*}"
    done
    if [[ -z "$parent" ]]; then
      parent=/
    fi
    if [[ ! -w "$parent" || ! -x "$parent" ]]; then
      doctor_bad "state directory $dir cannot be created, $parent is not writable; fix: make $parent writable or point XDG_STATE_HOME elsewhere"
      return 0
    fi
    doctor_ok "state directory $dir does not exist yet, the server creates it with mode 0700"
    return 0
  fi
  listing="$(ls -ldn -- "$dir")"
  read -r mode _ owner _ <<<"$listing"
  if [[ "$owner" != "$(id -u)" ]]; then
    doctor_bad "state directory $dir belongs to uid $owner, not to you; fix: use another XDG_STATE_HOME or remove it"
    return 0
  fi
  if [[ "${mode:4:6}" != '------' ]]; then
    doctor_bad "state directory $dir has mode ${mode:0:10}, others can get in; fix: chmod 700 $dir"
    return 0
  fi
  doctor_ok "state directory $dir (mode 0700, yours)"
}

doctor_socket() {
  local path="$1/tunnel.sock" limit bytes
  limit="$(socket_path_limit)"
  bytes="$(byte_length "$path")"
  if [[ "$bytes" -gt "$limit" ]]; then
    doctor_bad "socket path $path is $bytes bytes, the limit is $limit; fix: shorten XDG_STATE_HOME or SESSION"
    return 0
  fi
  doctor_ok "socket path is $bytes of $limit bytes"
}

doctor_state() {
  local problem dir
  if ! problem="$(session_problem)"; then
    doctor_bad "SESSION: $problem; fix: change SESSION"
    return 0
  fi
  SESSION_VALID=1
  doctor_ok "SESSION $SESSION (tmux server $(tmux_label))"
  if ! dir="$(state_dir)"; then
    doctor_bad 'state directory: HOME is not set; fix: set HOME or XDG_STATE_HOME'
    return 0
  fi
  doctor_state_dir "$dir"
  doctor_socket "$dir"
}

doctor_tmux_server() {
  if [[ -z "$SESSION_VALID" ]] || ! command -v tmux >/dev/null 2>&1; then
    return 0
  fi
  read_tag
  case "$TAG_STATE" in
    none) doctor_ok "tmux server $(tmux_label) is not running" ;;
    ours) doctor_ok "tmux server $(tmux_label) is running and is ours" ;;
    untagged) doctor_bad "tmux server $(tmux_label) was not started by pitwall (no $TAG_OPTION tag), start and stop refuse to touch it; fix: use another SESSION, or stop it with tmux -L $(tmux_label) kill-server if it is yours" ;;
    foreign) doctor_bad "tmux server $(tmux_label) was started for another pitwall ($(printable_tag)), start and stop refuse to touch it; fix: use another SESSION" ;;
  esac
}

doctor_env_file() {
  if [[ -n "$ENV_PROBLEM" ]]; then
    doctor_bad "$ENV_PROBLEM; fix: correct that in $CHECKOUT/.env"
    return 0
  fi
  if [[ -e "$ENV_FILE" ]]; then
    doctor_ok '.env parses'
    return 0
  fi
  doctor_ok '.env is not there, the defaults apply'
}

doctor_directory() {
  if [[ ! -d "$2" ]]; then
    doctor_bad "$1 $2 is not a directory; fix: create it or change $1 in .env"
    return 0
  fi
  doctor_ok "$1 $2"
}

doctor_projects() {
  local word path missing='' count=0
  local -a words
  split_words words "$PROJECTS"
  for word in ${words[@]+"${words[@]}"}; do
    count=$((count + 1))
    if ! path="$(expand_home "$word" PROJECTS 2>&1)"; then
      doctor_bad "$path"
      return 0
    fi
    if [[ ! -d "$path" ]]; then
      missing+=" $word"
    fi
  done
  if [[ -n "$missing" ]]; then
    doctor_bad "PROJECTS has no directory named$missing; fix: create them or change PROJECTS in .env"
    return 0
  fi
  doctor_ok "PROJECTS $count directories"
}

doctor_directories() {
  if ! resolve_directories; then
    doctor_bad "$DIRECTORY_PROBLEM"
    return 0
  fi
  if [[ -z "$EFFECTIVE_ROOT" ]]; then
    doctor_bad 'ROOT: HOME is not set; fix: set ROOT in .env'
    return 0
  fi
  doctor_directory ROOT "$EFFECTIVE_ROOT"
  if is_home "$EFFECTIVE_ROOT"; then
    doctor_note 'ROOT is your home directory; narrow ROOT in .env'
  fi
  doctor_directory DIR "$RESOLVED_DIR"
  doctor_projects
}

# status parses the flags exactly as start does (DIR inside ROOT, MODE, ENV_DENY, ARGS), and then
# only reads the pid file: it starts no server and mints no login link. Explicit tests, because
# errexit does not apply inside the substitution that runs this.
server_config_problem() {
  build_server_args
  if ! { "$NODE" "$SERVER_JS" status "${SERVER_ARGS[@]}" >/dev/null; } 2>&1; then
    return 1
  fi
}

doctor_server_config() {
  local problem
  if [[ -z "$NODE_USABLE" || -z "$SESSION_VALID" ]]; then
    return 0
  fi
  if ! problem="$(server_config_problem 2>&1)"; then
    doctor_bad "the server refuses these settings: ${problem%%$'\n'*}; fix: correct the settings in .env"
    return 0
  fi
  doctor_ok 'the server accepts these settings'
}

# pi is optional: without it every session runs on Claude Code, which is no failure unless
# DEFAULT_HARNESS asks for pi, since the server then refuses to start. The server
# takes --pi-path from ARGS, else the first pi on its PATH, which is this one. Unlike a sign in
# helper, which doctor never runs, pi is run once with --version, a call that only prints.
doctor_pi() {
  local path version
  path="$(args_value --pi-path)"
  if [[ -n "$path" ]]; then
    if [[ ! -f "$path" || ! -x "$path" ]]; then
      doctor_bad "pi: --pi-path $path is not an executable file; fix: correct --pi-path in ARGS"
      return 0
    fi
  elif ! path="$(command -v pi)"; then
    if [[ "$DEFAULT_HARNESS" == pi ]]; then
      doctor_bad 'pi: none on PATH, but DEFAULT_HARNESS is pi; fix: install pi, give --pi-path in ARGS, or change DEFAULT_HARNESS'
      return 0
    fi
    doctor_ok 'pi: none on PATH, so sessions run on Claude Code only (optional: install pi, or give --pi-path in ARGS)'
    return 0
  fi
  if ! version="$("$path" --version 2>/dev/null)"; then
    doctor_note "pi $path: --version failed, so pi sessions may not start; run \`$path --version\` to see why"
    return 0
  fi
  doctor_ok "pi ${version%%$'\n'*} $path"
}

# Every check runs, whatever the ones before found. Nothing here calls the model or prints a
# secret: the sign in is judged by what exists, never by what it holds.
cmd_doctor() {
  local before
  doctor_colors
  doctor_node
  doctor_tmux
  doctor_dependencies
  doctor_sdk_binary
  doctor_signin
  doctor_state
  doctor_tmux_server
  doctor_env_file
  before="$DOCTOR_FAILURES"
  doctor_pi
  doctor_directories
  # A setting already reported above would only be reported a second time by the server.
  if [[ "$DOCTOR_FAILURES" -eq "$before" ]]; then
    doctor_server_config
  fi
  if [[ "$DOCTOR_FAILURES" -gt 0 ]]; then
    echo "doctor: $DOCTOR_FAILURES failed"
    return 1
  fi
  echo 'doctor: all checks passed'
}

# noclobber makes the creation fail rather than replace a .env written in the meantime.
create_env_file() {
  if [[ ! -f "$ENV_EXAMPLE" ]]; then
    die ".env.example is missing from $CHECKOUT"
  fi
  if ! (
    umask 077
    set -o noclobber
    cat -- "$ENV_EXAMPLE" >"$ENV_FILE"
  ); then
    die "could not create $ENV_FILE"
  fi
}

# make install asks only on a first install, and only when someone can answer.
cmd_init() {
  if [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]]; then
    echo ".env already exists, left as is: $ENV_FILE"
    return 0
  fi
  create_env_file
  if [[ "${1:-}" == --ask && -t 0 ]]; then
    echo "created $ENV_FILE"
    load_config
    configure
    return 0
  fi
  echo "created $ENV_FILE; the defaults apply until you uncomment a line, start with ROOT"
}

# Sets ANSWER to the line read, or to the default $2 for an empty line. Once the input has ended,
# every question takes its default.
ask() {
  local line=''
  if [[ -n "$2" ]]; then
    printf '%s [%s]: ' "$1" "$2"
  else
    printf '%s: ' "$1"
  fi
  if [[ -z "$INPUT_ENDED" ]] && IFS= read -r line; then
    line="$(trim "$line")"
  else
    INPUT_ENDED=1
    line="$(trim "$line")"
    echo
  fi
  ANSWER="${line:-$2}"
}

# An answer that is refused is asked again, unless nothing more can be read.
refuse_answer() {
  printf '%s\n' "$1" >&2
  if [[ -n "$INPUT_ENDED" ]]; then
    die 'config: no valid answer before the end of the input'
  fi
}

# Prints the directory $1 without .., symbolic links or doubled slashes, as the server resolves it
# with realpath, so that paths are compared by what they are and not by how they are written.
physical_path() {
  local physical
  if ! physical="$(CDPATH='' cd -P -- "$1" 2>/dev/null && pwd -P)"; then
    physical="$1"
  fi
  printf '%s' "$physical"
}

ask_root() {
  local path current="$ROOT"
  if [[ -z "$current" ]]; then
    current='~'
  fi
  while true; do
    ask 'Sessions may only run inside this directory (ROOT)' "$current"
    if ! path="$(expand_home "$ANSWER" ROOT 2>&1)"; then
      refuse_answer "$path"
      continue
    fi
    if [[ ! -d "$path" ]]; then
      refuse_answer "ROOT $path is not a directory"
      continue
    fi
    break
  done
  NEW_ROOT="$ANSWER"
  ROOT_PATH="$(physical_path "$path")"
  ROOT_PATH="${ROOT_PATH%/}"
  if is_home "$path"; then
    echo 'note: ROOT is your home directory; a narrower one keeps sessions out of the rest'
  fi
}

# Prints what is wrong with the PROJECTS words of $1 and fails, or prints nothing.
projects_problem() {
  local word path
  local -a words
  split_words words "$1"
  for word in ${words[@]+"${words[@]}"}; do
    if ! path="$(expand_home "$word" PROJECTS 2>&1)"; then
      printf '%s' "$path"
      return 1
    fi
    if [[ ! -d "$path" ]]; then
      printf '%s is not a directory' "$word"
      return 1
    fi
    path="$(physical_path "$path")"
    path="${path%/}"
    if [[ "$path" != "$ROOT_PATH" && "$path/" != "$ROOT_PATH/"* ]]; then
      printf '%s is not inside ROOT %s' "$word" "${ROOT_PATH:-/}"
      return 1
    fi
  done
}

ask_projects() {
  local problem
  while true; do
    ask 'Favorite directories inside ROOT, separated by spaces, - for none (PROJECTS)' "$PROJECTS"
    if [[ "$ANSWER" == - ]]; then
      ANSWER=''
    fi
    if ! problem="$(projects_problem "$ANSWER")"; then
      refuse_answer "$problem"
      continue
    fi
    break
  done
  NEW_PROJECTS="$ANSWER"
}

# True when the word $1 is one of the flags that follow it, as --flag or --flag=value.
is_one_of_flags() {
  local word="$1" flag
  shift
  for flag in "$@"; do
    if [[ "$word" == "$flag" || "$word" == "$flag="* ]]; then
      return 0
    fi
  done
  return 1
}

# Prints the value ARGS gives to the flag $1, written --flag value or --flag=value, or nothing.
args_value() {
  local flag="$1" word next=''
  local -a words
  split_words words "$ARGS"
  for word in ${words[@]+"${words[@]}"}; do
    if [[ -n "$next" ]]; then
      printf '%s' "$word"
      return 0
    fi
    if [[ "$word" == "$flag" ]]; then
      next=1
    elif [[ "$word" == "$flag="* ]]; then
      printf '%s' "${word#"$flag="}"
      return 0
    fi
  done
}

# Prints the words of ARGS without the flags given as arguments, written --flag=value or
# --flag value.
args_without_flags() {
  local word skip='' kept=''
  local -a words
  split_words words "$ARGS"
  for word in ${words[@]+"${words[@]}"}; do
    if [[ -n "$skip" ]]; then
      skip=''
      continue
    fi
    if is_one_of_flags "$word" "$@"; then
      if [[ "$word" != *=* ]]; then
        skip=1
      fi
      continue
    fi
    kept+="${kept:+ }$word"
  done
  printf '%s' "$kept"
}

is_port() {
  local pattern='^[1-9][0-9]{0,4}$'
  if [[ "$1" =~ $pattern && "$1" -le 65535 ]]; then
    return 0
  fi
  return 1
}

# A remote server listens on its socket, reached through ssh; a local one on 127.0.0.1, where the
# browser of the same machine opens it. The login link takes the port of --port by default, and
# --port cannot be combined with --socket, so local drops every flag that says where to listen.
ask_place() {
  local current place=remote kept
  current="$(args_value --port)"
  if [[ -n "$current" ]]; then
    place=local
  fi
  while true; do
    ask 'Is the browser on another machine, through SSH (remote), or on this one (local)' "$place"
    case "$ANSWER" in
      remote | local) break ;;
    esac
    refuse_answer 'answer remote or local'
  done
  PLACE="$ANSWER"
  if [[ "$PLACE" == remote ]]; then
    NEW_ARGS="$(args_without_flags --port)"
    return 0
  fi
  while true; do
    ask 'Port of the page on 127.0.0.1' "${current:-$LOCAL_PORT}"
    if is_port "$ANSWER"; then
      break
    fi
    refuse_answer 'the port must be a number from 1 to 65535'
  done
  kept="$(args_without_flags "${LISTEN_FLAGS[@]}")"
  NEW_ARGS="${kept:+$kept }--port=$ANSWER"
}

# Asked only when the server would find pi: on Claude Code alone there is nothing to choose.
ask_harness() {
  NEW_HARNESS="$DEFAULT_HARNESS"
  if [[ -z "$(args_value --pi-path)" ]] && ! command -v pi >/dev/null; then
    return 0
  fi
  while true; do
    ask 'Harness selected in advance for new sessions, claude, pi, or none to be asked each time (DEFAULT_HARNESS)' "${DEFAULT_HARNESS:-none}"
    case "$ANSWER" in
      claude | pi)
        NEW_HARNESS="$ANSWER"
        break
        ;;
      none)
        NEW_HARNESS=''
        break
        ;;
    esac
    refuse_answer 'answer claude, pi or none'
  done
}

# Puts KEY=VALUE in ENV_LINES where the first line setting KEY was, else under its commented
# example, else at the end. The other lines setting KEY go, since the last one would win. An empty
# VALUE leaves KEY unset, so the default applies.
set_env_line() {
  local key="$1" entry="$1=$2" line text placed='' example=-1
  local -a lines=()
  if [[ -z "$2" ]]; then
    placed=1
  fi
  for line in ${ENV_LINES[@]+"${ENV_LINES[@]}"}; do
    text="$(trim "${line%$'\r'}")"
    if [[ "$text" != '#'* && "$text" == *=* && "$(trim "${text%%=*}")" == "$key" ]]; then
      if [[ -z "$placed" ]]; then
        lines+=("$entry")
        placed=1
      fi
      continue
    fi
    lines+=("$line")
    if [[ "$example" -lt 0 && "$text" == "#$key="* ]]; then
      example="${#lines[@]}"
    fi
  done
  if [[ -z "$placed" && "$example" -ge 0 ]]; then
    lines=("${lines[@]:0:example}" "$entry" "${lines[@]:example}")
  elif [[ -z "$placed" ]]; then
    lines+=("$entry")
  fi
  ENV_LINES=(${lines[@]+"${lines[@]}"})
}

read_env_lines() {
  local line
  ENV_LINES=()
  while IFS= read -r line || [[ -n "$line" ]]; do
    ENV_LINES+=("$line")
  done <"$ENV_FILE"
}

# The new file is written next to .env, then renamed over it, so .env is never left half written.
write_env_lines() {
  local next="$ENV_FILE.config.$$"
  if ! (
    umask 077
    set -o noclobber
    printf '%s\n' ${ENV_LINES[@]+"${ENV_LINES[@]}"} >"$next"
  ); then
    rm -f -- "$next"
    die "could not write $next"
  fi
  if ! mv -f -- "$next" "$ENV_FILE"; then
    rm -f -- "$next"
    die "could not replace $ENV_FILE"
  fi
}

configure() {
  INPUT_ENDED=''
  ask_root
  ask_projects
  ask_place
  ask_harness
  read_env_lines
  set_env_line ROOT "$NEW_ROOT"
  set_env_line PROJECTS "$NEW_PROJECTS"
  set_env_line DEFAULT_HARNESS "$NEW_HARNESS"
  set_env_line ARGS "$NEW_ARGS"
  write_env_lines
  echo "saved $ENV_FILE"
  if [[ "$PLACE" == local ]]; then
    echo 'next: make start, then open the login link it prints in a browser on this machine'
  else
    echo 'next: make start, then add the LocalForward line it prints to ~/.ssh/config on your laptop'
  fi
  echo 'a server that runs already takes the new settings with make restart'
}

# .env is read with the settings given to this command on top, so make config ROOT=~/code offers
# ~/code.
cmd_config() {
  if [[ -L "$ENV_FILE" ]]; then
    die ".env is a symbolic link, config does not replace it; edit $ENV_FILE by hand"
  fi
  if [[ ! -e "$ENV_FILE" ]]; then
    create_env_file
    echo "created $ENV_FILE"
  fi
  load_config
  configure
}

# Which setting an option names, so that a typo is an error and nothing is assigned by guess.
option_setting() {
  local name
  for name in "${SETTING_NAMES[@]}"; do
    if [[ "$1" == "--$(printf '%s' "$name" | tr 'A-Z_' 'a-z-')" ]]; then
      echo "$name"
      return 0
    fi
  done
  die "unknown option $1, see \"help\""
}

# Options become PW_ variables, exported so that the tmux server and its pane see them too.
parse_options() {
  local option value name
  while [[ "$#" -gt 0 ]]; do
    option="$1"
    case "$option" in
      --check)
        CHECK=1
        shift
        continue
        ;;
      --*=*)
        value="${option#*=}"
        option="${option%%=*}"
        shift
        ;;
      --*)
        if [[ "$#" -lt 2 ]]; then
          die "$option needs a value"
        fi
        value="$2"
        shift 2
        ;;
      *)
        die "unexpected argument $option; settings are options like --name, see \"help\""
        ;;
    esac
    name="$(option_setting "$option")"
    printf -v "PW_$name" '%s' "$value"
    export "PW_$name"
  done
}

main() {
  local command="${1:-help}"
  if [[ "$#" -gt 0 ]]; then
    shift
  fi
  keep_user_environment
  case "$command" in
    help | -h | --help)
      usage
      ;;
    init)
      if [[ "$#" -gt 1 ]] || [[ "$#" -eq 1 && "$1" != --ask ]]; then
        die 'init takes no argument other than --ask'
      fi
      cmd_init "$@"
      ;;
    start | stop | restart | status | url | logs | attach | serve | doctor | config)
      parse_options "$@"
      if [[ -n "$CHECK" && "$command" != status ]]; then
        die '--check only applies to status'
      fi
      case "$command" in
        doctor) load_config_lenient report ;;
        # stop stays strict: a skipped SESSION line would make it stop another instance
        status | logs | attach) load_config_lenient ;;
        *) load_config ;;
      esac
      "cmd_$command"
      ;;
    *)
      usage >&2
      exit 1
      ;;
  esac
}

main "$@"
