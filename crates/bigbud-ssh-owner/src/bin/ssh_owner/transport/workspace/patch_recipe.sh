
# E4c patch saves (appended to PATH_WALK, which sets $target and refuses a symlink anywhere on
# the path). POSIX sh only (dash, BusyBox ash, bash, BSD sh). Arguments after the root and the
# relative path: $3 the upload id (32 lowercase hex digits), $4 the step, then the step's own
# numbers. Every answer is one line "BIGBUD_WORKSPACE_PATCH_V1 ..." and exit 0; any other end
# is an I/O failure the owner reports as such (or, for commit, as an unknown outcome).
say() { printf 'BIGBUD_WORKSPACE_PATCH_V1 %s\n' "$*"; exit 0; }
case "$3" in ''|*[!0-9a-f]*) exit 1 ;; esac
[ "${#3}" -eq 32 ] || exit 1
dir=${target%/*}
pre=$dir
dir=${dir:-/}
payload=$pre/.bigbud-upload-$3.payload
stage=$pre/.bigbud-upload-$3.stage
staging=$pre/.bigbud-upload-$3.lock
umask 077
plain() { [ -f "$1" ] && [ ! -L "$1" ]; }
count() {
  c=$(wc -c < "$1" | tr -d ' ') || return 1
  case "$c" in ''|*[!0-9]*) return 1 ;; esac
}
number() { case "$1" in ''|*[!0-9]*) exit 1 ;; esac; }
# stat of $2 as GNU/BusyBox format $1 (-c) or BSD/macOS format $3 (-f), into $v.
statf() {
  v=$(stat -c "$1" -- "$2" 2>/dev/null) || v=$(stat -f "$3" -- "$2" 2>/dev/null) ||
    say refused hostTool
}
version() { statf '%s %Y %Z %i' "$target" '%z %m %c %i'; printf '%s' "$v"; }
# Truncate $1 to $2 bytes (POSIX dd truncates at the seek point unless conv=notrunc).
cut_to() { dd if=/dev/null of="$1" bs=1 seek="$2" count=0 2>/dev/null; }
# D16 and D3: refuse what a rename would change or can't do safely.
checks() {
  [ -e "$target" ] || [ -L "$target" ] || say refused conflict -
  plain "$target" || say refused notRegular
  statf '%h %u %g %s' "$target" '%l %u %g %z'
  set -f
  # shellcheck disable=SC2086
  set -- $v
  set +f
  links=$1 owner=$2 group=$3 size=$4
  [ "$links" = 1 ] || say refused hardLinked
  [ "$owner" = "$(id -u)" ] || say refused owner
  [ -w "$target" ] || say refused fileNotWritable
  { [ -w "$dir" ] && [ -x "$dir" ]; } || say refused folderNotWritable
}
# Refuse before replacing a file if a rename could drop ACLs or extended attributes.
# Linux ls does not show user xattrs, and BusyBox ls can also miss ACLs, so Linux asks getfattr
# (ACLs are system.posix_acl_* xattrs, so it sees both), else python3's os.listxattr, as the
# whole-file recipe does; with neither the save is refused (D16a). An SELinux label is not
# user metadata: the replacement gets the folder's. A filesystem without xattr support has none
# (getfattr's ENOTSUP and python3's alike).
linux_xattrs() {
  if command -v getfattr >/dev/null 2>&1 &&
    names=$(getfattr -m - --absolute-names -- "$1" 2>/dev/null); then
    names=$(printf '%s\n' "$names" | sed '/^#/d;/^$/d;/^security\.selinux$/d')
    [ -z "$names" ] || return 3
    return 0
  fi
  # getfattr failed: on a filesystem without xattr support (ENOTSUP, as python3 below treats
  # it; LC_ALL=C keeps the message English) there is no metadata to lose.
  if command -v getfattr >/dev/null 2>&1; then
    case $(getfattr -m - --absolute-names -- "$1" 2>&1 >/dev/null) in
      *'Operation not supported'*) return 0 ;;
    esac
  fi
  command -v python3 >/dev/null 2>&1 || return 1
  python3 -I -c 'import errno, os, sys
try: n = os.listxattr(sys.argv[1], follow_symlinks=False)
except OSError as e: sys.exit(0 if e.errno in (errno.ENOTSUP, errno.EOPNOTSUPP) else 1)
sys.exit(3 if [x for x in n if x != "security.selinux"] else 0)' "$1" 2>/dev/null
}
require_no_metadata() {
  case "$2" in
    Linux)
      linux_xattrs "$1"
      case $? in 0) ;; 3) say refused attributes ;; *) say refused hostTool ;; esac ;;
    Darwin)
      listing=$(ls -ld -- "$1") || say refused hostTool
      case "$listing" in
        ??????????+*) say refused attributes ;;
        # macOS lists @ instead of + when a file has both an ACL and attributes.
        ??????????@*)
          acl=$(ls -led -- "$1" 2>/dev/null) || say refused hostTool
          [ -z "$(printf '%s\n' "$acl" | sed -n 2p)" ] || say refused attributes
          names=$(xattr -- "$1" 2>/dev/null) || say refused hostTool
          case "$names" in ''|com.apple.provenance) ;; *) say refused attributes ;; esac ;;
      esac ;;
    *) say refused hostTool ;;
  esac
}
# fsync one file (dd conv=fsync: GNU, BSD/macOS, BusyBox), else Perl, else a global sync.
fsync_file() {
  dd if=/dev/null of="$1" conv=notrunc,fsync bs=1 count=0 2>/dev/null ||
    perl -MIO::Handle -e 'open(my $f, "<", shift) or exit 1; $f->sync or exit 1' "$1" \
      2>/dev/null || sync
}
# fsync a folder (Perl; GNU sync takes paths; macOS and old BusyBox sync everything).
fsync_dir() {
  perl -MIO::Handle -e 'open(my $f, "<", shift) or exit 1; $f->sync or exit 1' "$1" \
    2>/dev/null || sync -- "$1" 2>/dev/null || sync
}
# One step at a time per upload: a step the owner timed out may still be running on the host
# (its `tail | head >> stage` outlives the session), so the next waits for it, up to 20 s.
stage_lock() {
  tries=0
  until mkdir -- "$staging" 2>/dev/null; do
    tries=$((tries + 1))
    [ "$tries" -le 20 ] || say refused staging
    # A lock a killed step left over 10 minutes ago is reclaimed. Renaming it first means
    # only one waiter wins it; the others find it gone or fresh (second review, finding 7).
    if [ -n "$(find "$staging" -prune -mmin +10 2>/dev/null)" ] &&
      mv -- "$staging" "$staging.$$" 2>/dev/null; then
      rmdir -- "$staging.$$" 2>/dev/null
      continue
    fi
    sleep 1
  done
  trap 'rmdir -- "$staging" 2>/dev/null' EXIT
  trap 'exit 1' HUP INT TERM PIPE
}
# Staged files and step locks an ended save left in this folder over 10 minutes ago (never
# another live upload's: every step touches its payload). Only names this recipe creates
# (`.bigbud-upload-<32 hex>.payload|stage|lock`) owned by this identity are touched (second
# review, finding 8). Hosts whose find lacks -mmin keep them.
staged_name() {
  name=${1##*/}
  id=${name#.bigbud-upload-}
  id=${id%.*}
  case "$id" in ''|*[!0-9a-f]*) return 1 ;; esac
  [ "${#id}" -eq 32 ] && [ ".bigbud-upload-$id.${name##*.}" = "$name" ] && [ -O "$1" ]
}
sweep_stale() {
  for stale in "$pre"/.bigbud-upload-*.payload "$pre"/.bigbud-upload-*.stage; do
    plain "$stale" && staged_name "$stale" || continue
    [ -n "$(find "$stale" -prune -mmin +10 2>/dev/null)" ] && rm -f -- "$stale"
  done
  for stale in "$pre"/.bigbud-upload-*.lock; do
    [ -d "$stale" ] && [ ! -L "$stale" ] && staged_name "$stale" || continue
    [ -n "$(find "$stale" -prune -mmin +10 2>/dev/null)" ] && rmdir -- "$stale" 2>/dev/null
  done
  return 0
}
hashtool() {
  if command -v sha256sum >/dev/null 2>&1; then tool=sha256sum
  elif command -v shasum >/dev/null 2>&1; then tool='shasum -a 256'
  elif command -v openssl >/dev/null 2>&1; then tool='openssl dgst -sha256 -r'
  else say refused hostTool
  fi
}
# SHA-256 of $1 into $h (`openssl -r` prints `*stdin`: split the words, never glob them).
digest() {
  out=$($tool < "$1") || return 1
  h=
  set -f
  for word in $out; do [ "${#word}" -eq 64 ] && h=$word; done
  set +f
  case "$h" in ''|*[!0-9a-f]*) return 1 ;; esac
}

case "$4" in
begin)
  # $5 new|resume, $6 KiB the staged files need with margin, $7 the base size.
  number "$6"; number "$7"
  checks
  platform=$(uname -s) || say refused hostTool
  require_no_metadata "$target" "$platform"
  [ "$size" = "$7" ] || say refused conflict -
  if [ "$5" = resume ]; then
    plain "$payload" || say refused unknownUpload
    count "$payload" || exit 1
    say ok "$c"
  fi
  avail=$(df -P -k -- "$dir" 2>/dev/null | awk 'NR == 2 { print $4 }')
  case "$avail" in ''|*[!0-9]*) say refused hostTool ;; esac
  [ "$avail" -ge "$6" ] || say refused space
  sweep_stale
  rm -f -- "$payload" "$stage"
  ( set -C; : > "$payload" ) 2>/dev/null || exit 1
  say ok 0
  ;;
part)
  # $5 the bytes held before this part, $6 after it; the part is stdin.
  number "$5"; number "$6"
  plain "$target" || say refused conflict -
  plain "$payload" || say refused unknownUpload
  count "$payload" || exit 1
  [ "$c" -ge "$5" ] || say refused outOfOrder "$c"
  if [ "$c" -gt "$5" ]; then cut_to "$payload" "$5" || exit 1; fi
  cat >> "$payload" || exit 1
  count "$payload" || exit 1
  [ "$c" = "$6" ] || say refused outOfOrder "$c"
  say ok "$c"
  ;;
compose)
  # $5 the staged bytes so far, then triplets: b|p, 1-based start, length.
  number "$5"
  plain "$payload" || say refused unknownUpload
  plain "$target" || say refused conflict -
  stage_lock
  if [ "$5" = 0 ]; then
    rm -f -- "$stage"
    ( set -C; : > "$stage" ) 2>/dev/null || exit 1
  fi
  plain "$stage" || say refused restart 0
  count "$stage" || exit 1
  [ "$c" -ge "$5" ] || say refused restart "$c"
  if [ "$c" -gt "$5" ]; then cut_to "$stage" "$5" || exit 1; fi
  touch -- "$payload" 2>/dev/null
  shift 5
  while [ "$#" -ge 3 ]; do
    case "$1" in b) source=$target ;; p) source=$payload ;; *) exit 1 ;; esac
    number "$2"; number "$3"
    tail -c +"$2" -- "$source" | head -c "$3" >> "$stage" || exit 1
    shift 3
  done
  count "$stage" || exit 1
  say ok "$c"
  ;;
seal)
  # $5 the result size, $6 its SHA-256, $7 the base's SHA-256.
  number "$5"
  hashtool
  stage_lock
  # A missing stage is rebuilt (the payload decides whether the upload still exists).
  plain "$stage" || say refused restart 0
  count "$stage" || exit 1
  digest "$stage" || say refused hostTool
  if [ "$c" = "$5" ] && [ "$h" = "$6" ]; then say ok "$c"; fi
  plain "$target" || say refused conflict -
  digest "$target" || say refused hostTool
  [ "$h" = "$7" ] || say refused conflict "$h"
  say refused mismatch
  ;;
commit)
  # $5 the base's SHA-256, $6 the result's, $7 the result size, $8 the lock directory name.
  number "$7"
  result=$6 base=$5 size_wanted=$7
  case "$8" in .bigbud-lock-*[!0-9a-f]*|'') exit 1 ;; .bigbud-lock-*) ;; *) exit 1 ;; esac
  [ "${#8}" -eq 77 ] || exit 1
  hashtool
  plain "$stage" || say refused unknownUpload
  checks
  count "$stage" || exit 1
  [ "$c" = "$size_wanted" ] || say refused mismatch
  stage_lock
  lock=$pre/$8
  if ! mkdir -- "$lock" 2>/dev/null; then
    # Reclaim only a lock a killed patch commit left over 10 minutes ago, never one holding
    # the guarded recipe's evidence file.
    if [ -e "$lock/operation" ] || [ -z "$(find "$lock" -prune -mmin +10 2>/dev/null)" ]; then
      say refused busy
    fi
    # Rename first so only one commit wins a stale lock (second review, finding 7).
    { mv -- "$lock" "$lock.$$" 2>/dev/null && rmdir -- "$lock.$$" 2>/dev/null &&
      mkdir -- "$lock" 2>/dev/null; } || say refused busy
  fi
  trap 'rmdir -- "$lock" "$staging" 2>/dev/null' EXIT
  before=$(version)
  digest "$target" || say refused hostTool
  [ "$h" = "$base" ] || say refused conflict "$h"
  statf '%a %g' "$target" '%Mp%Lp %g'
  set -f
  # shellcheck disable=SC2086
  set -- $v
  set +f
  mode=$1 group=$2
  case "$mode" in ????*) [ "${mode%???}" = 0 ] || say refused attributes ;; esac
  statf '%g' "$stage" '%g'
  if [ "$v" != "$group" ]; then chgrp "$group" "$stage" 2>/dev/null || say refused owner; fi
  platform=$(uname -s) || say refused hostTool
  require_no_metadata "$target" "$platform"
  require_no_metadata "$stage" "$platform"
  chmod "${mode#0}" "$stage" 2>/dev/null || exit 1
  fsync_file "$stage" || exit 1
  # The stage was sealed earlier: hash it again, so bytes changed since (by anything) are
  # never published (review finding 2). Then the target's version, then the rename.
  plain "$stage" || say refused mismatch
  count "$stage" || exit 1
  [ "$c" = "$size_wanted" ] || say refused mismatch
  digest "$stage" || say refused hostTool
  [ "$h" = "$result" ] || say refused mismatch
  [ "$(version)" = "$before" ] || say refused conflict -
  plain "$target" || say refused conflict -
  mv -f -- "$stage" "$target" || say refused io
  rm -f -- "$payload"
  fsync_dir "$dir"
  say saved "$result"
  ;;
abort)
  rm -f -- "$payload" "$stage"
  say ok 0
  ;;
sweep)
  # Connect, Disconnect and orphan clean-up of a folder this owner staged in.
  sweep_stale
  say ok 0
  ;;
*) exit 1 ;;
esac
