#import "macosFilePromise.inApp.h"
#include <mutex>
#include <string>
#include <unordered_map>

namespace {
// ui::kUTTypeChromiumDataTransferCustomData: the pasteboard type Chromium's web contents view
// registers for and reads `DataTransfer` custom MIME data from, whoever started the drag.
NSString *const kWebCustomDataType = @"org.chromium.web-custom-data";
constexpr size_t kMaxMimeTypeBytes = 128;
constexpr size_t kMaxValueBytes = 16 * 1024;
std::mutex gPendingMutex;
std::unordered_map<void *, NSData *> gPendingWebDragData;
#ifdef BIGBUD_FILE_PROMISE_PROOF
int gProofLeftMouseButton = -1;
#endif

void AppendUInt32(NSMutableData *data, uint32_t value) {
  const uint32_t littleEndian = CFSwapInt32HostToLittle(value);
  [data appendBytes:&littleEndian length:sizeof(littleEndian)];
}

// base::Pickle::WriteString16: the UTF-16 unit count, the units, then zero padding to 4 bytes.
void AppendString16(NSMutableData *data, NSString *string) {
  NSData *units = [string dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
  AppendUInt32(data, static_cast<uint32_t>(units.length / sizeof(unichar)));
  [data appendData:units];
  [data increaseLengthBy:(4 - units.length % 4) % 4];
}

NSString *ReadBoundedString(napi_env env, napi_value value, size_t maxBytes) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length == 0 || length > maxBytes) return nil;
  std::string bytes(length + 1, '\0');
  if (napi_get_value_string_utf8(env, value, bytes.data(), bytes.size(), &length) != napi_ok) return nil;
  return [[NSString alloc] initWithBytes:bytes.data() length:length encoding:NSUTF8StringEncoding];
}
} // namespace

@implementation BBInAppFilePromiseProvider
- (NSArray<NSPasteboardType> *)writableTypesForPasteboard:(NSPasteboard *)pasteboard {
  NSArray<NSPasteboardType> *types = [super writableTypesForPasteboard:pasteboard];
  return self.webCustomData ? [types arrayByAddingObject:kWebCustomDataType] : types;
}
- (NSPasteboardWritingOptions)writingOptionsForType:(NSPasteboardType)type pasteboard:(NSPasteboard *)pasteboard {
  if ([type isEqualToString:kWebCustomDataType]) return 0;
  return [super writingOptionsForType:type pasteboard:pasteboard];
}
- (id)pasteboardPropertyListForType:(NSPasteboardType)type {
  if ([type isEqualToString:kWebCustomDataType]) return self.webCustomData;
  return [super pasteboardPropertyListForType:type];
}
@end

@implementation BBFilePromiseDragSource
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
  if (self.ended) self.ended(operation, point);
}
@end

bool BBReadWindowKey(napi_env env, napi_value value, void **key) {
  bool isBuffer = false;
  void *data = nullptr;
  size_t length = 0;
  if (napi_is_buffer(env, value, &isBuffer) != napi_ok || !isBuffer || napi_get_buffer_info(env, value, &data, &length) != napi_ok || length != sizeof(void *))
    return false;
  *key = *reinterpret_cast<void **>(data);
  return *key != nullptr;
}

NSData *BBWebCustomDataPickle(NSString *mimeType, NSString *value) {
  if (!mimeType.length || !value.length) return nil;
  NSMutableData *payload = [NSMutableData data];
  AppendUInt32(payload, 1);
  AppendString16(payload, mimeType);
  AppendString16(payload, value);
  NSMutableData *pickle = [NSMutableData data];
  AppendUInt32(pickle, static_cast<uint32_t>(payload.length));
  [pickle appendData:payload];
  return pickle;
}

NSData *BBTakePendingWebDragData(void *windowKey) {
  std::lock_guard<std::mutex> lock(gPendingMutex);
  auto found = gPendingWebDragData.find(windowKey);
  if (found == gPendingWebDragData.end()) return nil;
  NSData *data = found->second;
  gPendingWebDragData.erase(found);
  return data;
}

BOOL BBDragEndedInsideApp(NSPoint screenPoint) {
  NSInteger number = [NSWindow windowNumberAtPoint:screenPoint belowWindowWithWindowNumber:0];
  return number > 0 && [NSApp windowWithWindowNumber:number] != nil;
}

BOOL BBLeftMouseButtonIsDown(void) {
#ifdef BIGBUD_FILE_PROMISE_PROOF
  if (gProofLeftMouseButton >= 0) return gProofLeftMouseButton == 1;
#endif
  return ([NSEvent pressedMouseButtons] & 1) != 0;
}

void BBSetLeftMouseButtonForProof(int state) {
#ifdef BIGBUD_FILE_PROMISE_PROOF
  gProofLeftMouseButton = state;
#else
  (void)state;
#endif
}

napi_value BBCancelFilePromiseSilently(napi_env env, napi_value onCancel) {
  napi_value global, reason, ignored, yes;
  napi_get_global(env, &global);
  napi_get_null(env, &reason);
  if (napi_call_function(env, global, onCancel, 1, &reason, &ignored) != napi_ok) return nullptr;
  napi_get_boolean(env, true, &yes);
  return yes;
}

// setPendingWebDragData(windowHandle) clears; (windowHandle, mimeType, value) sets the data that
// the next startFilePromise for that window carries. Returns whether data is now pending.
napi_value SetPendingWebDragData(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void *key = nullptr;
  if ((argc != 1 && argc != 3) || !BBReadWindowKey(env, argv[0], &key)) return nullptr;
  NSData *pickle = nil;
  if (argc == 3) {
    NSString *mimeType = ReadBoundedString(env, argv[1], kMaxMimeTypeBytes);
    NSString *value = ReadBoundedString(env, argv[2], kMaxValueBytes);
    if (mimeType && value) pickle = BBWebCustomDataPickle(mimeType, value);
  }
  {
    std::lock_guard<std::mutex> lock(gPendingMutex);
    if (pickle)
      gPendingWebDragData[key] = pickle;
    else
      gPendingWebDragData.erase(key);
  }
  napi_value result;
  napi_get_boolean(env, pickle != nil, &result);
  return result;
}
