verify_route() {
    local home meta socket=$state/terminal.sock
    home=$(/usr/bin/readlink -f -- "$account_home") || return 1
    [[ $state == "$home/.bigbud-terminal" ]] || return 1
    export HOME="$home"
    # The validated binary parent already checks every ancestor including HOME.
    # Only the verified server may create state, under its own directory lock.
    if [[ $start == 1 && ! -L $state && ! -e $state ]]; then return 0; fi
    private_dir "$state" || return 1
    if [[ $start == 1 && ! -L $socket && ! -e $socket ]]; then return 0; fi
    [[ ! -L $socket && -S $socket ]] || return 1
    meta=$(/usr/bin/stat -c '%u:%a' -- "$socket") || return 1
    [[ $meta == "$EUID:700" ]]
}
account_home=$5
