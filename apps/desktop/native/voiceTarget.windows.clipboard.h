constexpr size_t kMaxClipboardFormats = 128;
constexpr size_t kMaxClipboardBytes = 32 * 1024 * 1024;

struct ClipboardSource {
  UINT format;
  HANDLE data;
  size_t size;
};

HANDLE create_history_marker() {
  HGLOBAL marker = GlobalAlloc(GMEM_MOVEABLE, sizeof(DWORD));
  auto *value = marker ? static_cast<DWORD *>(GlobalLock(marker)) : nullptr;
  if (!value) {
    if (marker)
      GlobalFree(marker);
    return nullptr;
  }
  *value = FALSE;
  GlobalUnlock(marker);
  return marker;
}

void create_clipboard_window() {
  static const wchar_t name[] = L"bigbud-voice-delivery-owner";
  WNDCLASSW cls = {};
  cls.lpfnWndProc = DefWindowProcW;
  cls.hInstance = GetModuleHandleW(nullptr);
  cls.lpszClassName = name;
  if (!RegisterClassW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS)
    return;
  clipboardWindow = CreateWindowExW(0, name, L"", 0, 0, 0, 0, 0, nullptr,
                                    nullptr, cls.hInstance, nullptr);
}

bool clipboard_data_size(UINT format, HANDLE data, size_t *size) {
  if (!data || format == CF_OWNERDISPLAY ||
      (format >= CF_PRIVATEFIRST && format <= CF_PRIVATELAST))
    return false;
  uint64_t bytes = 0;
  if (format == CF_BITMAP || format == CF_DSPBITMAP) {
    BITMAP bitmap = {};
    if (GetObjectW(static_cast<HBITMAP>(data), sizeof(bitmap), &bitmap) !=
            sizeof(bitmap) ||
        bitmap.bmWidthBytes <= 0 || bitmap.bmHeight <= 0)
      return false;
    bytes = static_cast<uint64_t>(bitmap.bmWidthBytes) *
                static_cast<uint64_t>(bitmap.bmHeight) +
            4096;
  } else if (format == CF_PALETTE) {
    const UINT count =
        GetPaletteEntries(static_cast<HPALETTE>(data), 0, 0, nullptr);
    if (!count)
      return false;
    bytes = sizeof(LOGPALETTE) +
            static_cast<uint64_t>(count) * sizeof(PALETTEENTRY);
  } else if (format == CF_ENHMETAFILE || format == CF_DSPENHMETAFILE) {
    bytes = GetEnhMetaFileBits(static_cast<HENHMETAFILE>(data), 0, nullptr);
  } else if (format == CF_METAFILEPICT || format == CF_DSPMETAFILEPICT) {
    if (GlobalSize(data) < sizeof(METAFILEPICT))
      return false;
    auto *picture = static_cast<METAFILEPICT *>(GlobalLock(data));
    if (!picture)
      return false;
    const UINT metafileBytes = GetMetaFileBitsEx(picture->hMF, 0, nullptr);
    GlobalUnlock(data);
    if (!metafileBytes)
      return false;
    bytes = GlobalSize(data) + static_cast<uint64_t>(metafileBytes);
  } else {
    bytes = GlobalSize(data);
  }
  if (!bytes || bytes > kMaxClipboardBytes ||
      bytes > static_cast<uint64_t>(SIZE_MAX))
    return false;
  *size = static_cast<size_t>(bytes);
  return true;
}

HANDLE duplicate_global(HANDLE source) {
  const SIZE_T size = GlobalSize(source);
  if (!size)
    return nullptr;
  void *input = GlobalLock(source);
  if (!input)
    return nullptr;
  HGLOBAL copy = GlobalAlloc(GMEM_MOVEABLE, size);
  if (copy) {
    void *output = GlobalLock(copy);
    if (output) {
      std::memcpy(output, input, size);
      GlobalUnlock(copy);
    } else {
      GlobalFree(copy);
      copy = nullptr;
    }
  }
  GlobalUnlock(source);
  return copy;
}

HANDLE duplicate_data(UINT format, HANDLE source) {
  if (!source || format == CF_OWNERDISPLAY ||
      (format >= CF_PRIVATEFIRST && format <= CF_PRIVATELAST))
    return nullptr;
  if (format == CF_BITMAP || format == CF_DSPBITMAP)
    return CopyImage(source, IMAGE_BITMAP, 0, 0, LR_CREATEDIBSECTION);
  if (format == CF_PALETTE) {
    const UINT count =
        GetPaletteEntries(static_cast<HPALETTE>(source), 0, 0, nullptr);
    if (!count)
      return nullptr;
    const size_t size = sizeof(LOGPALETTE) + (count - 1) * sizeof(PALETTEENTRY);
    std::unique_ptr<uint8_t[]> bytes(new (std::nothrow) uint8_t[size]);
    if (!bytes)
      return nullptr;
    auto *palette = reinterpret_cast<LOGPALETTE *>(bytes.get());
    palette->palVersion = 0x300;
    palette->palNumEntries = static_cast<WORD>(count);
    if (GetPaletteEntries(static_cast<HPALETTE>(source), 0, count,
                          palette->palPalEntry) != count)
      return nullptr;
    return CreatePalette(palette);
  }
  if (format == CF_ENHMETAFILE || format == CF_DSPENHMETAFILE)
    return CopyEnhMetaFileW(static_cast<HENHMETAFILE>(source), nullptr);
  if (format == CF_METAFILEPICT || format == CF_DSPMETAFILEPICT) {
    if (GlobalSize(source) < sizeof(METAFILEPICT))
      return nullptr;
    auto *picture = static_cast<METAFILEPICT *>(GlobalLock(source));
    if (!picture)
      return nullptr;
    HGLOBAL copy = GlobalAlloc(GMEM_MOVEABLE, sizeof(METAFILEPICT));
    auto *cloned =
        copy ? static_cast<METAFILEPICT *>(GlobalLock(copy)) : nullptr;
    if (!cloned) {
      if (copy)
        GlobalFree(copy);
      GlobalUnlock(source);
      return nullptr;
    }
    *cloned = *picture;
    cloned->hMF = CopyMetaFileW(picture->hMF, nullptr);
    const bool copied = cloned->hMF != nullptr;
    GlobalUnlock(copy);
    GlobalUnlock(source);
    if (!copied) {
      GlobalFree(copy);
      return nullptr;
    }
    return copy;
  }
  if (format >= CF_GDIOBJFIRST && format <= CF_GDIOBJLAST)
    return nullptr;
  return duplicate_global(source);
}

void discard_data(UINT format, HANDLE data) {
  if (!data)
    return;
  if (format == CF_BITMAP || format == CF_DSPBITMAP || format == CF_PALETTE)
    DeleteObject(data);
  else if (format == CF_ENHMETAFILE || format == CF_DSPENHMETAFILE)
    DeleteEnhMetaFile(static_cast<HENHMETAFILE>(data));
  else if (format == CF_METAFILEPICT || format == CF_DSPMETAFILEPICT) {
    if (GlobalSize(data) >= sizeof(METAFILEPICT)) {
      auto *picture = static_cast<METAFILEPICT *>(GlobalLock(data));
      if (picture) {
        if (picture->hMF)
          DeleteMetaFile(picture->hMF);
        GlobalUnlock(data);
      }
    }
    GlobalFree(data);
  } else
    GlobalFree(data);
}

bool clipboard_owned() {
  return clipboardStaged && GetClipboardOwner() == clipboardWindow &&
         GetClipboardSequenceNumber() == stagedSequence;
}

void discard_snapshot() {
  for (const auto &item : backup)
    discard_data(item.format, item.data);
  backup.clear();
  snapshotReady = false;
}

bool snapshot_clipboard() {
  if (!OpenClipboard(clipboardWindow))
    return false;
  const DWORD sequence = GetClipboardSequenceNumber();
  ClipboardSource sources[kMaxClipboardFormats] = {};
  size_t count = 0;
  size_t total = 0;
  bool ok = true;
  UINT format = 0;
  for (;;) {
    SetLastError(ERROR_SUCCESS);
    format = EnumClipboardFormats(format);
    if (!format) {
      const DWORD error = GetLastError();
      ok = error == ERROR_SUCCESS || error == ERROR_NO_MORE_FILES;
      break;
    }
    if (count == kMaxClipboardFormats) {
      ok = false;
      break;
    }
    HANDLE data = GetClipboardData(format);
    size_t size = 0;
    if (!clipboard_data_size(format, data, &size) ||
        size > kMaxClipboardBytes - total) {
      ok = false;
      break;
    }
    sources[count++] = {format, data, size};
    total += size;
  }

  std::vector<ClipboardItem> copied;
  if (ok) {
    for (size_t i = 0; i < count; ++i) {
      HANDLE data = duplicate_data(sources[i].format, sources[i].data);
      if (!data) {
        ok = false;
        break;
      }
      try {
        copied.push_back({sources[i].format, data});
      } catch (...) {
        discard_data(sources[i].format, data);
        ok = false;
        break;
      }
    }
  }
  const bool stable = sequence == GetClipboardSequenceNumber();
  CloseClipboard();
  if (!ok || !stable) {
    for (const auto &item : copied)
      discard_data(item.format, item.data);
    return false;
  }
  backup = std::move(copied);
  originalSequence = sequence;
  snapshotReady = true;
  return true;
}
