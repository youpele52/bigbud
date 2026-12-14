#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <initguid.h>

#include <stdio.h>
#include <uiautomationclient.h>

static bool secure = false;
static int report(const char *status) {
  puts(secure ? "secure" : status);
  fflush(stdout);
  return 0;
}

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
struct Target {
  HWND window = nullptr;
  HWND edit = nullptr;
  Ref<IUIAutomationElement> field;
  Ref<IUIAutomationTextRange> range;
  bool capture(IUIAutomation *uia) {
    window = GetForegroundWindow();
    if (!window || FAILED(uia->GetFocusedElement(&field.value)) || !field.value)
      return false;
    BOOL password = TRUE, focused = FALSE, enabled = FALSE;
    if (FAILED(field->get_CurrentIsPassword(&password)))
      return false;
    if (password) {
      secure = true;
      return false;
    }
    CONTROLTYPEID type = 0;
    if (FAILED(field->get_CurrentControlType(&type)) ||
        type != UIA_EditControlTypeId ||
        FAILED(field->get_CurrentHasKeyboardFocus(&focused)) || !focused ||
        FAILED(field->get_CurrentIsEnabled(&enabled)) || !enabled)
      return false;
    int owner = 0;
    DWORD pid = 0;
    if (!GetWindowThreadProcessId(window, &pid) ||
        FAILED(field->get_CurrentProcessId(&owner)) ||
        static_cast<DWORD>(owner) != pid)
      return false;
    UIA_HWND native = nullptr;
    if (FAILED(field->get_CurrentNativeWindowHandle(&native)) || !native)
      return false;
    edit = static_cast<HWND>(native);
    DWORD editPid = 0;
    if (!IsWindow(edit) || !GetWindowThreadProcessId(edit, &editPid) ||
        editPid != pid)
      return false;
    GUITHREADINFO info = {};
    info.cbSize = sizeof(info);
    wchar_t kind[64] = {};
    if (!GetGUIThreadInfo(GetWindowThreadProcessId(window, nullptr), &info) ||
        info.hwndFocus != edit || GetAncestor(edit, GA_ROOT) != window ||
        !GetClassNameW(edit, kind, 64) ||
        (lstrcmpiW(kind, L"Edit") && lstrcmpiW(kind, L"RichEdit20W") &&
         lstrcmpiW(kind, L"RichEdit50W")) ||
        (GetWindowLongPtrW(edit, GWL_STYLE) & (ES_PASSWORD | ES_READONLY)))
      return false;
    Ref<IUIAutomationValuePattern> value;
    BOOL readonly = TRUE;
    if (FAILED(field->GetCurrentPatternAs(
            UIA_ValuePatternId, IID_IUIAutomationValuePattern,
            reinterpret_cast<void **>(&value.value))) ||
        !value.value || FAILED(value->get_CurrentIsReadOnly(&readonly)) ||
        readonly)
      return false;
    Ref<IUIAutomationTextPattern> text;
    Ref<IUIAutomationTextRangeArray> selections;
    int size = 0;
    return SUCCEEDED(field->GetCurrentPatternAs(
               UIA_TextPatternId, IID_IUIAutomationTextPattern,
               reinterpret_cast<void **>(&text.value))) &&
           text.value && SUCCEEDED(text->GetSelection(&selections.value)) &&
           selections.value && SUCCEEDED(selections->get_Length(&size)) &&
           size == 1 && SUCCEEDED(selections->GetElement(0, &range.value)) &&
           range.value && window == GetForegroundWindow();
  }
  bool matches(IUIAutomation *uia) {
    Target next;
    BOOL same = FALSE, unchanged = FALSE;
    return next.capture(uia) && next.window == window && next.edit == edit &&
           SUCCEEDED(
               uia->CompareElements(field.value, next.field.value, &same)) &&
           same && SUCCEEDED(range->Compare(next.range.value, &unchanged)) &&
           unchanged;
  }
};
static int run() {
  Ref<IUIAutomation> uia;
  if (FAILED(CoCreateInstance(CLSID_CUIAutomation, nullptr,
                              CLSCTX_INPROC_SERVER, IID_IUIAutomation,
                              reinterpret_cast<void **>(&uia.value))) ||
      !uia.value)
    return report("unavailable");
  Target target;
  if (!target.capture(uia.value))
    return report("unavailable");
  report("ready-v1");
  HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
  char bytes[65541];
  DWORD used = 0;
  for (;;) {
    DWORD available = 0;
    if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr)) {
      if (GetLastError() == ERROR_BROKEN_PIPE)
        break;
      return report("lost");
    }
    if (!target.matches(uia.value))
      return report("lost");
    if (!available) {
      Sleep(120);
      continue;
    }
    if (available > sizeof(bytes) - used)
      return report("lost");
    DWORD received = 0;
    if (!ReadFile(input, bytes + used, available, &received, nullptr) ||
        !received)
      return report("lost");
    used += received;
  }
  if (used < 4)
    return report("lost");
  const DWORD payloadSize =
      (static_cast<DWORD>(static_cast<unsigned char>(bytes[0])) << 24) |
      (static_cast<DWORD>(static_cast<unsigned char>(bytes[1])) << 16) |
      (static_cast<DWORD>(static_cast<unsigned char>(bytes[2])) << 8) |
      static_cast<unsigned char>(bytes[3]);
  if (!payloadSize || payloadSize > 65536 || used != payloadSize + 4)
    return report("lost");
  wchar_t text[4096];
  const int size =
      MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes + 4,
                          static_cast<int>(payloadSize), text, 4096);
  if (size <= 0)
    return report("lost");
  if (size >= 4096)
    return report("lost");
  for (int i = 0; i < size; i++)
    if (text[i] < 32 || text[i] == 127)
      return report("lost");
  text[size] = 0;
  if (!target.matches(uia.value))
    return report("lost");
  DWORD_PTR result = 0;
  return report(SendMessageTimeoutW(target.edit, EM_REPLACESEL, TRUE,
                                    reinterpret_cast<LPARAM>(text),
                                    SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT, 500,
                                    &result)
                    ? "inserted"
                    : "uncertain");
}
int main() {
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)))
    return report("unavailable");
  int result = run();
  CoUninitialize();
  return result;
}
