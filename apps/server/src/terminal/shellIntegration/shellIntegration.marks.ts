/**
 * Shell snippets for bigbud's tagged OSC 133 markers (`bb=1`), used by command suggestions.
 * Byte budgets keep every OSC body under the reader's 4,096-byte limit: 1,024 bytes encode to
 * at most 3,072. A `*_full=1` flag is sent only when the value was not cut.
 */

/** Longest command or folder, in bytes before encoding, that a tagged marker carries uncut. */
export const TAGGED_VALUE_MAX_BYTES = 1024;

/**
 * Percent-encodes the first `$2` bytes (default 240) of `$1` into REPLY without a subshell per
 * character; REPLY_FULL is 1 when nothing was cut. Shared by zsh and bash.
 */
export const POSIX_URL_ENCODE = `
__bigbud_urlencode() {
  local LC_ALL=C max="\${2:-240}" out="" c n hex i
  local s="\${1:0:$max}"
  REPLY_FULL=
  (( \${#1} <= max )) && REPLY_FULL=1
  for (( i = 0; i < \${#s}; i++ )); do
    c="\${s:$i:1}"
    case "$c" in
      [a-zA-Z0-9._~/=:,+@-]) out+="$c" ;;
      # Masked: bash 3.2 sign-extends bytes over 0x7f ("%FFFFFFFFFFFFFFC3").
      *) printf -v n '%d' "'$c"; printf -v hex '%%%02X' $(( n & 255 )); out+="$hex" ;;
    esac
  done
  REPLY="$out"
}`;

/** Prints the tagged prompt marker: the shell's own suggestion feature and the folder. */
function posixPromptMark(nativeCheck: string): string {
  return `
__bigbud_prompt_mark() {
  local native=none
  ${nativeCheck}
  __bigbud_urlencode "$PWD" ${TAGGED_VALUE_MAX_BYTES}
  printf '\\033]133;A;bb=1;native=%s;cwd_url=%s%s\\007' "$native" "$REPLY" "\${REPLY_FULL:+;cwd_full=1}"
}`;
}

/** zsh-autosuggestions, unless disabled. zsh-autocomplete is left to screen observation (A0.8). */
export const ZSH_PROMPT_MARK = posixPromptMark(
  "(( (${+functions[_zsh_autosuggest_start]} || ${+widgets[autosuggest-accept]}) && ! ${+_ZSH_AUTOSUGGEST_DISABLED} )) && native=zsh-autosuggestions",
);

/** ble.sh draws its own suggestions in bash. */
export const BASH_PROMPT_MARK = posixPromptMark('[[ -n "$BLE_VERSION" ]] && native=ble');

/**
 * bash: the entry number of the newest history line, in REPLY (empty without history).
 * `$HISTCMD` is not used: bash 3.2 keeps it at 1 inside the DEBUG trap.
 */
export const BASH_HISTORY_NUMBER = `
__bigbud_history_number() {
  local h
  h=$(HISTTIMEFORMAT= builtin history 1)
  h="\${h#"\${h%%[![:space:]]*}"}"
  REPLY="\${h%%[![:digit:]]*}"
  # "%5d%c %s": the number, then "  " or "* " (an edited entry), then the line.
  __bigbud_history_line="\${h#"$REPLY"}"
  __bigbud_history_line="\${__bigbud_history_line:2}"
}`;

/**
 * bash preexec parameters after `cmdline_url`: the full line from history, only when it entered
 * history (the entry number moved) and fits uncut. Sets REPLY to the parameter text or "".
 */
export const BASH_HISTORY_PARAMS = `
__bigbud_history_params() {
  local before="$__bigbud_history_seen"
  __bigbud_history_number
  REPLY_PARAMS=
  [[ -n "$REPLY" && "$REPLY" != "$before" ]] || return 0
  __bigbud_history_seen="$REPLY"
  __bigbud_urlencode "$__bigbud_history_line" ${TAGGED_VALUE_MAX_BYTES}
  [[ -n "$REPLY_FULL" ]] && REPLY_PARAMS=";history_url=$REPLY;history_full=1"
}`;

/** fish: tagged prompt marker. `fish` is always reported until A0.8 records a version rule. */
export const FISH_PROMPT_MARK = `
function __bigbud_prompt_mark --on-event fish_prompt
  set -l cwd (string escape --style=url -- "$PWD")
  if test (string length -- "$cwd") -le ${TAGGED_VALUE_MAX_BYTES * 3}
    printf '\\033]133;A;bb=1;native=fish;cwd_url=%s;cwd_full=1\\007' "$cwd"
  else
    printf '\\033]133;A;bb=1;native=fish\\007'
  end
end`;

/** fish: the full command when its encoding fits the budget, otherwise today's 240-character cut. */
export const FISH_PREEXEC_MARK = `
function __bigbud_preexec --on-event fish_preexec
  set -l full (string escape --style=url -- "$argv[1]")
  if test (string length -- "$full") -le ${TAGGED_VALUE_MAX_BYTES * 3}
    printf '\\033]133;C;bb=1;cmdline_url=%s;cmdline_full=1\\007' "$full"
  else
    printf '\\033]133;C;bb=1;cmdline_url=%s\\007' (string escape --style=url -- (string sub -l 240 -- "$argv[1]"))
  end
  set -g __bigbud_started 1
end`;
