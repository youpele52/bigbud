const session = "bigbudfixture";
const prompt = "turnone";

/** A fake Claude CLI that invokes the actual launch-scoped hook commands it receives. */
export const terminalHookSshProvider = `#!/bin/sh
set -eu
[ "$1" = "--settings" ] || exit 81
settings=$2
run_hook() {
  event=$1
  payload=$2
  if [ "$event" = "Notification" ]; then
    selector='.hooks.Notification[0].hooks[0].command'
  else
    selector=".hooks.$event[0].hooks[0].command"
  fi
  command=$(printf '%s' "$settings" | jq -r "$selector")
  [ -n "$command" ] && [ "$command" != "null" ] || exit 82
  printf '%s\\n' "$payload" | /bin/sh -c "$command"
}
run_hook SessionStart '{"hook_event_name":"SessionStart","session_id":"${session}"}'
run_hook UserPromptSubmit '{"hook_event_name":"UserPromptSubmit","session_id":"${session}","prompt_id":"${prompt}"}'
run_hook Notification '{"hook_event_name":"Notification","notification_type":"permission_prompt","session_id":"${session}","prompt_id":"${prompt}"}'
run_hook Stop '{"hook_event_name":"Stop","session_id":"${session}","prompt_id":"${prompt}"}'
`;
