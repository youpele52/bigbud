#define WIN32_LEAN_AND_MEAN
#include "voiceDelivery.h"

// The UI Automation headers need COM's `interface`, which WIN32_LEAN_AND_MEAN leaves out of
// windows.h, so ole2.h comes first. initguid.h then defines their GUIDs in this file.
#include <windows.h>

#include <ole2.h>

#include <initguid.h>

#include <uiautomationclient.h>

#include <algorithm>
#include <cstring>
#include <memory>
#include <new>
#include <vector>

namespace {
template <typename T> struct Ref {
  T *value = nullptr;
  Ref() = default;
  Ref(const Ref &) = delete;
  Ref &operator=(const Ref &) = delete;
  ~Ref() {
    if (value)
      value->Release();
  }
  T *operator->() const { return value; }
};

struct ClipboardItem {
  UINT format;
  HANDLE data;
};
struct Target {
  HWND window = nullptr;
  DWORD pid = 0;
  Ref<IUIAutomationElement> field;
};

Target target;
Ref<IUIAutomation> automation;
HWND clipboardWindow = nullptr;
std::vector<ClipboardItem> backup;
DWORD stagedSequence = 0;
DWORD originalSequence = 0;
bool snapshotReady = false;
bool clipboardStaged = false;
bool posted = false;
bool restored = false;
bool secure = false;

#include "voiceTarget.windows.clipboard.h"

bool secure_field(IUIAutomationElement *element) {
  BOOL password = TRUE;
  if (FAILED(element->get_CurrentIsPassword(&password)) || password) {
    secure = true;
    return true;
  }
  VARIANT state;
  VariantInit(&state);
  const HRESULT result = element->GetCurrentPropertyValue(
      UIA_LegacyIAccessibleStatePropertyId, &state);
  secure = SUCCEEDED(result) && (state.vt == VT_I4 || state.vt == VT_UI4) &&
           (state.ulVal & STATE_SYSTEM_PROTECTED) != 0;
  VariantClear(&state);
  return secure;
}

bool inspect_field(IUIAutomationElement *element) {
  if (!element || secure_field(element))
    return false;
  CONTROLTYPEID type = 0;
  BOOL focused = FALSE, enabled = FALSE;
  if (FAILED(element->get_CurrentControlType(&type)) ||
      (type != UIA_EditControlTypeId && type != UIA_DocumentControlTypeId) ||
      FAILED(element->get_CurrentHasKeyboardFocus(&focused)) || !focused ||
      FAILED(element->get_CurrentIsEnabled(&enabled)) || !enabled)
    return false;

  VARIANT readonly;
  VariantInit(&readonly);
  const HRESULT propertyResult = element->GetCurrentPropertyValue(
      UIA_ValueIsReadOnlyPropertyId, &readonly);
  bool canEdit = SUCCEEDED(propertyResult) && readonly.vt == VT_BOOL &&
                 readonly.boolVal == VARIANT_FALSE;
  VariantClear(&readonly);
  return canEdit;
}

bool foreground_bound() {
  DWORD pid = 0;
  return target.window && IsWindow(target.window) &&
         GetForegroundWindow() == target.window &&
         GetWindowThreadProcessId(target.window, &pid) && pid == target.pid;
}

bool current_field() {
  if (!automation.value || !foreground_bound())
    return false;
  Ref<IUIAutomationElement> field;
  if (FAILED(automation->GetFocusedElement(&field.value)) || !field.value ||
      !inspect_field(field.value))
    return false;
  int owner = 0;
  if (FAILED(field->get_CurrentProcessId(&owner)) || owner < 0 ||
      static_cast<DWORD>(owner) != target.pid)
    return false;
  BOOL same = FALSE;
  return target.field.value &&
         SUCCEEDED(automation->CompareElements(target.field.value, field.value,
                                               &same)) &&
         same && GetForegroundWindow() == target.window;
}

void release_automation() {
  if (target.field.value) {
    target.field.value->Release();
    target.field.value = nullptr;
  }
  if (automation.value) {
    automation.value->Release();
    automation.value = nullptr;
  }
  target.window = nullptr;
  target.pid = 0;
}

bool modifiers_up() {
  const int keys[] = {VK_CONTROL, VK_LCONTROL, VK_RCONTROL, VK_SHIFT,
                      VK_LSHIFT,  VK_RSHIFT,   VK_MENU,     VK_LMENU,
                      VK_RMENU,   VK_LWIN,     VK_RWIN};
  for (int key : keys)
    if (GetAsyncKeyState(key) & 0x8000)
      return false;
  return true;
}

bool bind_foreground() {
  target.window = GetForegroundWindow();
  if (!target.window || !GetWindowThreadProcessId(target.window, &target.pid) ||
      !target.pid)
    return false;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr,
                              CLSCTX_INPROC_SERVER, IID_IUIAutomation,
                              reinterpret_cast<void **>(&automation.value))) ||
      !automation.value)
    return false;
  Ref<IUIAutomationElement> field;
  if (FAILED(automation->GetFocusedElement(&field.value)) || !field.value)
    return false;
  if (secure_field(field.value))
    return false;
  int owner = 0;
  if (FAILED(field->get_CurrentProcessId(&owner)) || owner < 0 ||
      static_cast<DWORD>(owner) != target.pid || !inspect_field(field.value))
    return false;
  target.field.value = field.value;
  field.value = nullptr;
  return true;
}

} // namespace

extern "C" int32_t voice_capture(void) {
  release_automation();
  secure = false;
  if (bind_foreground())
    return 1;
  const int32_t result = secure ? -1 : 0;
  release_automation();
  return result;
}

extern "C" int32_t voice_watch(void) {
  secure = false;
  if (!automation.value || !target.window || !foreground_bound())
    return 0;
  Ref<IUIAutomationElement> field;
  if (FAILED(automation->GetFocusedElement(&field.value)) || !field.value)
    return 0;
  return secure_field(field.value) ? -1 : 1;
}

extern "C" int32_t voice_wait_input(uint32_t ms) {
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  if (input == INVALID_HANDLE_VALUE || !input)
    return -1;
  const ULONGLONG start = GetTickCount64();
  for (;;) {
    DWORD available = 0;
    if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr))
      return -1;
    if (available)
      return 1;
    const ULONGLONG elapsed = GetTickCount64() - start;
    if (elapsed >= ms)
      return 0;
    const DWORD pause =
        static_cast<DWORD>(std::min<ULONGLONG>(10, ms - elapsed));
    Sleep(pause);
  }
}

extern "C" int32_t voice_check(void) {
  secure = false;
  if (!current_field())
    return secure ? -1 : 0;
  return modifiers_up() ? 1 : -2;
}

extern "C" int32_t voice_stage(const uint8_t *bytes, size_t length) {
  secure = false;
  if (snapshotReady || clipboardStaged || !bytes || length == 0 ||
      length > 65536 || !current_field() || !modifiers_up())
    return secure ? -1 : 0;
  if (std::memchr(bytes, 0, length))
    return 0;
  const int wideLength = MultiByteToWideChar(
      CP_UTF8, MB_ERR_INVALID_CHARS, reinterpret_cast<const char *>(bytes),
      static_cast<int>(length), nullptr, 0);
  if (wideLength <= 0)
    return 0;
  std::unique_ptr<wchar_t[]> text(
      new (std::nothrow) wchar_t[static_cast<size_t>(wideLength) + 1]);
  if (!text || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS,
                                   reinterpret_cast<const char *>(bytes),
                                   static_cast<int>(length), text.get(),
                                   wideLength) != wideLength)
    return 0;
  text[wideLength] = L'\0';
  const size_t payloadBytes =
      (static_cast<size_t>(wideLength) + 1) * sizeof(wchar_t);
  HGLOBAL payload = GlobalAlloc(GMEM_MOVEABLE, payloadBytes);
  auto *destination =
      payload ? static_cast<wchar_t *>(GlobalLock(payload)) : nullptr;
  if (!destination) {
    if (payload)
      GlobalFree(payload);
    return 0;
  }
  std::memcpy(destination, text.get(), payloadBytes);
  GlobalUnlock(payload);

  ClipboardItem pending[3] = {
      {CF_UNICODETEXT, payload}, {0, nullptr}, {0, nullptr}};
  const UINT historyFormat =
      RegisterClipboardFormatW(L"CanIncludeInClipboardHistory");
  const UINT cloudFormat =
      RegisterClipboardFormatW(L"CanUploadToCloudClipboard");
  size_t pendingCount = 1;
  if (historyFormat) {
    pending[pendingCount] = {historyFormat, create_history_marker()};
    if (!pending[pendingCount++].data) {
      for (const auto &item : pending)
        discard_data(item.format, item.data);
      return 0;
    }
  }
  if (cloudFormat) {
    pending[pendingCount] = {cloudFormat, create_history_marker()};
    if (!pending[pendingCount++].data) {
      for (const auto &item : pending)
        discard_data(item.format, item.data);
      return 0;
    }
  }

  create_clipboard_window();
  if (!clipboardWindow || !snapshot_clipboard()) {
    for (const auto &item : pending)
      discard_data(item.format, item.data);
    return 0;
  }
  secure = false;
  if (!current_field()) {
    for (const auto &item : pending)
      discard_data(item.format, item.data);
    return secure ? -1 : 0;
  }
  if (!modifiers_up() || voice_wait_input(0) < 0 ||
      !OpenClipboard(clipboardWindow)) {
    for (const auto &item : pending)
      discard_data(item.format, item.data);
    return 0;
  }
  const bool clipboardUnchanged =
      GetClipboardSequenceNumber() == originalSequence;
  if (!clipboardUnchanged || voice_wait_input(0) < 0) {
    CloseClipboard();
    for (const auto &item : pending)
      discard_data(item.format, item.data);
    return 0;
  }

  bool ok = EmptyClipboard() != FALSE;
  for (size_t i = 0; ok && i < pendingCount; ++i) {
    ok = SetClipboardData(pending[i].format, pending[i].data) != nullptr;
    if (ok)
      pending[i].data = nullptr;
  }
  CloseClipboard();
  for (const auto &item : pending)
    discard_data(item.format, item.data);
  stagedSequence = GetClipboardSequenceNumber();
  clipboardStaged = GetClipboardOwner() == clipboardWindow;
  posted = false;
  restored = false;
  return ok && clipboardStaged ? 1 : 0;
}

extern "C" int32_t voice_post(void) {
  secure = false;
  if (posted)
    return 0;
  if (!current_field())
    return secure ? -1 : 0;
  if (!modifiers_up() || !clipboard_owned() || voice_wait_input(0) < 0)
    return 0;
  INPUT events[4] = {};
  events[0].type = INPUT_KEYBOARD;
  events[0].ki.wVk = VK_CONTROL;
  events[1].type = INPUT_KEYBOARD;
  events[1].ki.wVk = 'V';
  events[2] = events[1];
  events[2].ki.dwFlags = KEYEVENTF_KEYUP;
  events[3] = events[0];
  events[3].ki.dwFlags = KEYEVENTF_KEYUP;
  posted = true;
  if (SendInput(4, events, sizeof(INPUT)) != 4) {
    INPUT release[2] = {};
    release[0].type = INPUT_KEYBOARD;
    release[0].ki.wVk = 'V';
    release[0].ki.dwFlags = KEYEVENTF_KEYUP;
    release[1].type = INPUT_KEYBOARD;
    release[1].ki.wVk = VK_CONTROL;
    release[1].ki.dwFlags = KEYEVENTF_KEYUP;
    SendInput(2, release, sizeof(INPUT));
    return 0;
  }
  return 1;
}

extern "C" int32_t voice_restore(void) {
  release_automation();
  if (restored || !snapshotReady)
    return 1;
  if (!clipboard_owned()) {
    discard_snapshot();
    restored = true;
    return 1;
  }
  bool opened = false;
  for (int attempt = 0; attempt < 10 && !opened; ++attempt) {
    opened = OpenClipboard(clipboardWindow) != FALSE;
    if (!opened)
      Sleep(10);
  }
  if (!opened)
    return 0;
  if (GetClipboardOwner() != clipboardWindow ||
      GetClipboardSequenceNumber() != stagedSequence) {
    CloseClipboard();
    discard_snapshot();
    restored = true;
    return 1;
  }
  bool ok = EmptyClipboard() != FALSE;
  for (auto &item : backup) {
    if (!ok)
      break;
    ok = SetClipboardData(item.format, item.data) != nullptr;
    if (ok)
      item.data = nullptr;
  }
  CloseClipboard();
  if (ok) {
    restored = true;
    clipboardStaged = false;
    discard_snapshot();
  }
  return ok ? 1 : 0;
}

int main() {
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)))
    return 1;
  const int32_t result = voice_delivery_run();
  const int32_t restoreResult = voice_restore();
  (void)restoreResult;
  release_automation();
  CoUninitialize();
  return result;
}
