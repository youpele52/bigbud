# PATH_WALK has validated the root and every component. Keep the same open
# regular file for metadata and payload, even when the path is later replaced.
[ -f "$target" ] || exit 3
exec 3< "$target" || exit 3
[ -f /dev/fd/3 ] || exit 3
size=$(stat -Lc %s /dev/fd/3 2>/dev/null) || size=$(stat -Lf %z /dev/fd/3) || exit 1
case "$size" in ''|*[!0-9]*) exit 1 ;; esac
printf 'BIGBUD_WORKSPACE_FILE_V1 %s\n' "$size" || exit 1
case "$3" in
  range) offset=$4; count=$5 ;;
  stream)
    # The HTTP owner decides the range *after* receiving the size. EOF here
    # cancels before any payload is read (including a 416 or abandoned GET).
    IFS=' ' read -r offset count extra || exit 0
    [ -z "$extra" ] || exit 1
    for n in "$offset" "$count"; do
      case "$n" in ''|*[!0-9]*|0[0-9]*) exit 1 ;; esac
      [ "${#n}" -le 16 ] && [ "$n" -le 9007199254740991 ] || exit 1
    done
    [ "$offset" -le "$size" ] && [ "$count" -le "$((size - offset))" ] || exit 1 ;;
  *) exit 1 ;;
esac
[ "$count" -gt 0 ] && [ "$offset" -lt "$size" ] || exit 0
block=65536; first=$((offset / block)); prefix=$((offset % block))
blocks=$(((prefix + count + block - 1) / block))
# A bounded pipe chain propagates backpressure. dd seeks the regular fd; the
# filters trim only the two edge blocks. The reader must require exact length.
dd bs="$block" skip="$first" count="$blocks" <&3 2>/dev/null |
  tail -c +"$((prefix + 1))" | head -c "$count"
