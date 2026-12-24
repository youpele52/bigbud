export function canUseLocalVoiceInRenderer() {
  if (typeof window === "undefined") return false;
  const role = window.desktopBridge?.getWindowRole?.() ?? "main";
  return Boolean(window.desktopBridge?.voice) && (role === "main" || role === "compact-chat");
}

export function canOpenVoiceSettings() {
  return (
    canUseLocalVoiceInRenderer() && (window.desktopBridge?.getWindowRole?.() ?? "main") === "main"
  );
}
