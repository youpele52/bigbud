#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
case "$(uname -m)" in
  arm64|aarch64) rust_target=aarch64-unknown-linux-musl; zig_target=aarch64-linux-musl ;;
  x86_64|amd64) rust_target=x86_64-unknown-linux-musl; zig_target=x86_64-linux-musl ;;
  *) printf '%s\n' "Unsupported fixture build host: $(uname -m)" >&2; exit 2 ;;
esac
if ! rustup target list --installed | grep -Fx "$rust_target" >/dev/null; then
  rustup target add "$rust_target"
fi

scratch=$(mktemp -d "${TMPDIR:-/tmp}/bigbud-hook-musl.XXXXXX")
trap 'rm -rf "$scratch"' EXIT HUP INT TERM
printf '%s\n' \
  '#define _GNU_SOURCE' \
  '#include <sys/syscall.h>' \
  '#include <unistd.h>' \
  'int renameat2(int olddirfd, const char *oldpath, int newdirfd, const char *newpath, unsigned int flags) {' \
  '  return (int)syscall(SYS_renameat2, olddirfd, oldpath, newdirfd, newpath, flags);' \
  '}' > "$scratch/renameat2.c"
zig cc -target "$zig_target" -c "$scratch/renameat2.c" -o "$scratch/renameat2.o"
cd "$repo_root"
RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=$scratch/renameat2.o" \
  cargo zigbuild --locked --target "$rust_target" -p bigbud-remote-agent --bin bigbud-remote-agent --release
printf '%s\n' "$repo_root/target/$rust_target/release/bigbud-remote-agent"
