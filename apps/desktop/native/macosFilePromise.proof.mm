#import "macosFilePromise.delegate.h"
#import "macosFilePromise.dragImage.h"
#import "macosFilePromise.inApp.h"
#include <node_api.h>
#include <string>

namespace {
bool ReadProofPath(napi_env env, napi_value value, std::string *out) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length == 0 || length > 4096) return false;
  out->resize(length + 1);
  if (napi_get_value_string_utf8(env, value, out->data(), out->size(), &length) != napi_ok) return false;
  out->resize(length);
  return true;
}

#ifdef BIGBUD_FILE_PROMISE_PROOF
napi_value WritePromiseProof(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string bytes;
  if (argc != 1 || !ReadProofPath(env, argv[0], &bytes)) return nullptr;
  NSString *destination = [[NSString alloc] initWithBytes:bytes.data() length:bytes.size() encoding:NSUTF8StringEncoding];
  if (!destination.isAbsolutePath) return nullptr;

  napi_deferred deferred;
  napi_value promise;
  napi_create_promise(env, &deferred, &promise);
  BBFilePromiseDelegate *delegate = [BBFilePromiseDelegate new];
  delegate.displayName = @"promise-proof.txt";
  delegate.writeHandler = ^(NSURL *url, void (^completion)(NSError *)) {
    NSError *error = nil;
    [@"bigbud AppKit file promise proof\n" writeToURL:url atomically:YES encoding:NSUTF8StringEncoding error:&error];
    completion(error);
  };
  NSFilePromiseProvider *provider = [[NSFilePromiseProvider alloc] initWithFileType:@"public.data" delegate:delegate];
  [delegate filePromiseProvider:provider
              writePromiseToURL:[NSURL fileURLWithPath:destination]
              completionHandler:^(NSError *error) {
                napi_handle_scope scope;
                napi_open_handle_scope(env, &scope);
                napi_value value;
                if (error) {
                  napi_create_string_utf8(env, error.localizedDescription.UTF8String, NAPI_AUTO_LENGTH, &value);
                  napi_reject_deferred(env, deferred, value);
                } else {
                  napi_get_undefined(env, &value);
                  napi_resolve_deferred(env, deferred, value);
                }
                napi_close_handle_scope(env, scope);
              }];
  return promise;
}

// Writes the in-app file promise to a private pasteboard and reports what a drop target sees.
napi_value WebDragDataProof(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string mimeBytes, valueBytes;
  if (argc != 2 || !ReadProofPath(env, argv[0], &mimeBytes) || !ReadProofPath(env, argv[1], &valueBytes)) return nullptr;
  BBFilePromiseDelegate *delegate = [BBFilePromiseDelegate new];
  delegate.displayName = @"promise-proof.txt";
  BBInAppFilePromiseProvider *provider = [[BBInAppFilePromiseProvider alloc] initWithFileType:@"public.data" delegate:delegate];
  provider.webCustomData = BBWebCustomDataPickle(@(mimeBytes.c_str()), @(valueBytes.c_str()));
  NSPasteboard *pasteboard = [NSPasteboard pasteboardWithUniqueName];
  [pasteboard clearContents];
  BOOL written = [pasteboard writeObjects:@[ provider ]];
  NSData *data = [pasteboard dataForType:@"org.chromium.web-custom-data"];
  napi_value result, types, value;
  napi_create_object(env, &result);
  napi_get_boolean(env, written, &value);
  napi_set_named_property(env, result, "written", value);
  napi_create_array(env, &types);
  uint32_t index = 0;
  for (NSString *type in pasteboard.types) {
    napi_create_string_utf8(env, type.UTF8String, NAPI_AUTO_LENGTH, &value);
    napi_set_element(env, types, index++, value);
  }
  napi_set_named_property(env, result, "types", types);
  napi_create_buffer_copy(env, data.length, data.bytes, nullptr, &value);
  napi_set_named_property(env, result, "webCustomData", value);
  [pasteboard releaseGlobally];
  return result;
}

// Builds the dragging item a row drag would use, in an offscreen view of the given size, and
// reports the frame and image it ends up with. Arguments: png, [x, y, width, height] of the row
// from the top-left of the content, [width, height] of the view, [x, y] of the mouse-down from
// the view's bottom-left corner.
napi_value DragImageProof(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void *bytes = nullptr;
  size_t length = 0;
  double numbers[8] = {};
  if (argc != 4 || napi_get_buffer_info(env, argv[0], &bytes, &length) != napi_ok) return nullptr;
  const uint32_t counts[] = {4, 2, 2};
  for (uint32_t group = 0, at = 0; group < 3; group++)
    for (uint32_t index = 0; index < counts[group]; index++, at++) {
      napi_value element;
      if (napi_get_element(env, argv[group + 1], index, &element) != napi_ok || napi_get_value_double(env, element, &numbers[at]) != napi_ok) return nullptr;
    }
  BBPendingDragImage *pending = [BBPendingDragImage new];
  pending.image = BBDecodeDragImage([NSData dataWithBytes:bytes length:length], NSMakeSize(numbers[2], numbers[3]));
  pending.rowRect = NSMakeRect(numbers[0], numbers[1], numbers[2], numbers[3]);
  NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, numbers[4], numbers[5])];
  NSEvent *mouseDown = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown
                                          location:NSMakePoint(numbers[6], numbers[7])
                                     modifierFlags:0
                                         timestamp:0
                                      windowNumber:0
                                           context:nil
                                       eventNumber:0
                                        clickCount:1
                                          pressure:1];
  NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:@""];
  BBSetDraggingItemImage(item, view, mouseDown, @"public.data", pending);
  NSImage *contents = item.imageComponents.firstObject.contents;
  NSBitmapImageRep *rep = (NSBitmapImageRep *)pending.image.representations.firstObject;
  const double reported[] = {NSMinX(item.draggingFrame), NSMinY(item.draggingFrame), NSWidth(item.draggingFrame), NSHeight(item.draggingFrame),
                             contents.size.width,        contents.size.height,       (double)rep.pixelsWide,      (double)rep.pixelsHigh};
  const char *names[] = {"frameX", "frameY", "frameWidth", "frameHeight", "imageWidth", "imageHeight", "pixelsWide", "pixelsHigh"};
  napi_value result, value;
  napi_create_object(env, &result);
  for (size_t index = 0; index < 8; index++) {
    napi_create_double(env, reported[index], &value);
    napi_set_named_property(env, result, names[index], value);
  }
  napi_get_boolean(env, pending.image != nil, &value);
  napi_set_named_property(env, result, "decoded", value);
  return result;
}

// A view in an offscreen window that is never shown, so startFilePromise can be called without a
// user: its handle is what Electron's getNativeWindowHandle() gives for a real window.
napi_value WindowHandleProof(napi_env env, napi_callback_info info) {
  static NSWindow *window = nil;
  [NSApplication sharedApplication];
  if (!window) window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 420, 288) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:YES];
  void *view = (__bridge void *)window.contentView;
  napi_value handle;
  napi_create_buffer_copy(env, sizeof(view), &view, nullptr, &handle);
  return handle;
}

// setLeftMouseButtonProof(true | false) stands in for the real left mouse button.
napi_value SetLeftMouseButtonProof(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  bool down = false;
  if (argc != 1 || napi_get_value_bool(env, argv[0], &down) != napi_ok) return nullptr;
  BBSetLeftMouseButtonForProof(down ? 1 : 0);
  return argv[0];
}
#endif
} // namespace

void AddMacFilePromiseProofExport(napi_env env, napi_value exports) {
#ifdef BIGBUD_FILE_PROMISE_PROOF
  napi_property_descriptor properties[] = {
      {"writePromiseProof", nullptr, WritePromiseProof, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"webDragDataProof", nullptr, WebDragDataProof, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"dragImageProof", nullptr, DragImageProof, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"windowHandleProof", nullptr, WindowHandleProof, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setLeftMouseButtonProof", nullptr, SetLeftMouseButtonProof, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
#else
  (void)env;
  (void)exports;
#endif
}
