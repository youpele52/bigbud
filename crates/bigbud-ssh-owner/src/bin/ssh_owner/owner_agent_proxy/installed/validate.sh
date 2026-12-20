
binary=$1 expected=$2 state=$3 limit=$4
fd=/proc/self/fd/9

trusted_dir() {
    [[ ! -L $1 && -d $1 ]] || return 1
    local meta owner mode
    meta=$(/usr/bin/stat -c '%u:%a' -- "$1") || return 1
    owner=${meta%:*} mode=${meta#*:}
    [[ $owner == 0 || $owner == "$EUID" ]] || return 1
    (( (8#$mode & 0022) == 0 || (owner == 0 && (8#$mode & 01000) != 0) ))
}

private_dir() {
    local rest=${1#/} dir= meta
    trusted_dir / || return 1
    while [[ -n $rest ]]; do
        dir+=/${rest%%/*}
        trusted_dir "$dir" || return 1
        if [[ $rest != */* ]]; then break; fi
        rest=${rest#*/}
    done
    meta=$(/usr/bin/stat -c '%u:%a' -- "$1") || return 1
    [[ $meta == "$EUID:700" || $meta == "$EUID:500" ]]
}

validate() {
    local parent=${binary%/*} socket=$state/supervisor.sock before opened meta size digest
    private_dir "${parent:-/}" && private_dir "$state" || return 1
    verify_route || return 1
    [[ ! -L $binary && -f $binary ]] || return 1
    meta=$(/usr/bin/stat -c '%u:%a:%h:%s' -- "$binary") || return 1
    size=${meta##*:}
    [[ $meta == "$EUID:500:1:$size" || $meta == "$EUID:700:1:$size" ]] || return 1
    (( size > 0 && size <= limit )) || return 1
    local fields='%d:%i:%f:%u:%h:%s:%y:%z'
    before=$(/usr/bin/stat -c "$fields" -- "$binary") || return 1
    exec 9<"$binary" || return 1
    opened=$(/usr/bin/stat -Lc "$fields" -- "$fd") || return 1
    [[ $before == "$opened" ]] || return 1
    digest=$(/usr/bin/head -c "$((limit + 1))" -- "$fd" | /usr/bin/sha256sum) || return 1
    [[ ${digest%% *} == "$expected" ]] || return 1
    opened=$(/usr/bin/stat -Lc "$fields" -- "$fd") || return 1
    [[ $before == "$opened" ]]
}

validate 2>/dev/null || exit 126
