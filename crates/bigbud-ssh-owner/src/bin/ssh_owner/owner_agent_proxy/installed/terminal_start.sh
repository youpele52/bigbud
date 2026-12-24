# Never probe by connecting. Only the server holding the state lock may recover
# stale sockets or win a startup race. Preserve spaces in the last field.
listening() {
    local num refs protocol flags type status inode path
    while read -r num refs protocol flags type status inode path; do
        if [[ $flags == 00010000 && $type == 0001 && $path == "$state/terminal.sock" ]]; then
            return 0
        fi
    done </proc/net/unix
    return 1
}
[[ -r /proc/net/unix ]] || exit 126
if ! listening; then
    # Cold start only: setsid(1) alone cannot close fd 9 on descriptor exec.
    [[ -x /usr/bin/python3 ]] || exit 126
    export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
    /usr/bin/python3 -I -S -B - <<'PY' || exit 126
import os

if os.execve not in os.supports_fd:
    raise SystemExit(126)
if os.fork() == 0:
    os.setsid()
    os.chdir(os.environ['HOME'])
    null = os.open('/dev/null', os.O_RDWR)
    for target in range(3):
        os.dup2(null, target)
    # Execute the hashed inode, closing even its descriptor on exec.
    for entry in os.listdir('/proc/self/fd'):
        fd = int(entry)
        if fd > 2 and fd != 9:
            os.closerange(fd, fd + 1)
    os.set_inheritable(9, False)
    os.execve(9, ['bigbud-remote-agent', '--terminal-server'], os.environ)
PY
    for ((attempt=0; attempt<60; attempt++)); do
        listening && break
        /usr/bin/sleep 0.05 || exit 126
    done
    listening || exit 126
fi
start=0
verify_route || exit 126
