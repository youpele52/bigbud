missing() {
    printf '\nbigbud-provider-lease %s missing\n' "$nonce" >&2
    exit 125
}

# A resume file must resolve beneath the account's own Pi sessions directory,
# and a Codex home to an existing directory beneath the account's home; both
# are resolved with every symlink followed, so a link cannot escape.
inside() {
    local root resolved
    root=$(/usr/bin/readlink -e -- "$2") && resolved=$(/usr/bin/readlink -e -- "$1") || return 1
    [[ $resolved == "$root"/* ]] && printf '%s\n' "$resolved"
}

[[ $(/usr/bin/uname -s) == Linux ]] || exit 126
{ trusted_path "$cwd" && cd -P -- "$cwd" && [[ $PWD == "$cwd" ]]; } 2>/dev/null || exit 126
if [[ $provider == omp ]]; then
    trusted_path "$HOME" || exit 126
    root=$HOME/.bigbud-omp
    directory=$root/$thread_key
    [[ $thread_key =~ ^[0-9a-f]{64}$ && $HOME == "$(/usr/bin/readlink -e -- "$HOME")" ]] || exit 126
    for folder in "$root" "$directory"; do
        if [[ $action == start && -z $resume && ! -e $folder ]]; then
            /usr/bin/mkdir -m 700 -- "$folder" 2>/dev/null || [[ -d $folder ]] || exit 126
        fi
        [[ ! -L $folder ]] || exit 126
        if [[ -e $folder ]]; then
            [[ -d $folder && -O $folder && $(/usr/bin/stat -c %a -- "$folder") == 700 ]] || exit 126
        fi
    done
    if [[ -n $resume ]]; then
        [[ ${resume%/*} == "$directory" && -f $resume && -O $resume && -s $resume && ! -L $resume && $(/usr/bin/stat -c %h -- "$resume") == 1 ]] || exit 126
    fi
elif [[ -n $resume ]]; then
    [[ $provider == pi ]] || exit 126
    resume=$(inside "$resume" "$HOME/.pi/agent/sessions") && [[ -f $resume ]] || exit 126
fi
if [[ -n $codex_home ]]; then
    [[ $provider == codex ]] || exit 126
    codex_home=$(inside "$codex_home" "$HOME") && [[ -d $codex_home ]] || exit 126
    export CODEX_HOME=$codex_home
fi
select_binary "$provider" || missing
unset PWD OLDPWD
[[ $action == probe ]] || [[ $question == 0 || $provider == codex ]] || exit 126
case $provider:$action in
    pi:probe | codex:probe | omp:probe) args=(--version) ;;
    omp:start)
        args=(--mode rpc-ui --session-dir "$directory")
        case $approval in
            always-ask|write|yolo) args+=(--approval-mode "$approval") ;;
            '') ;;
            *) exit 126 ;;
        esac ;;
    pi:start) args=(--mode rpc) && [[ -z $resume ]] || args+=(--session "$resume") ;;
    codex:start) args=(app-server) && [[ $question == 0 ]] ||
        args+=(-c features.default_mode_request_user_input=true) ;;
    *) exit 126 ;;
esac
[[ -z $entry ]] || args=("$entry" "${args[@]}")
# U19: the provider runs in the account's login environment, captured apart
# from any profile output, with the owner-selected executable and argv. A start
# runs under the shared remote session guard: its own process group, killed
# when this SSH session disappears (owner crash or channel loss).
capture_login_env || exit 126
# session_guard reserves descriptor 9 for stdin. Keep the validated OMP
# executable open separately across setsid; never reopen it by path.
if [[ $provider:$action == omp:start ]]; then
    exec 8<&9 || exit 126
    fd=/proc/self/fd/8
fi
run=(/usr/bin/env -i -- "${login_env[@]}" "$fd" "${args[@]}")
if [[ $provider:$action == omp:probe ]]; then
    version=$("${run[@]}" | /usr/bin/head -c 4097) || exit $?
    printf '%s\n%s\n' "$version" "$directory"
    exit
fi
if [[ $action == probe ]]; then exec "${run[@]}"; fi
session_guard 0 "${run[@]}"
exit
