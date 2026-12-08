#import "macosFilePromise.delegate.h"
#import "macosFilePromise.dragImage.h"
#import "macosFilePromise.inApp.h"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <algorithm>
#include <atomic>
#include <mutex>
#include <node_api.h>
#include <string>
#include <unordered_map>
#include <vector>

napi_value PublishMacPromisedItem(napi_env env, napi_callback_info info);
void AddMacFilePromiseProofExport(napi_env env, napi_value exports);

namespace {
// Only an upper bound: the guard is the latest mouse-down in this window with the button still held.
constexpr double kMouseEventLifetimeSeconds = 60.0;
constexpr double kPromiseTimeoutSeconds = 24.0 * 60.0 * 60.0;
constexpr double kAcceptedDropGraceSeconds = 120.0;

struct CapturedMouseDown {
  __strong NSEvent *event;
  CFTimeInterval capturedAt;
};
struct PromiseRequest {
  __strong NSFilePromiseProvider *provider;
  __strong id delegate;
  __strong id dragSource;
  void (^completion)(NSError *);
  __strong NSURL *destination;
  std::atomic<bool> completed{false};
  std::atomic<bool> writeStarted{false};
  napi_env env;
  napi_ref callback;
  napi_ref cancelCallback;
  void *windowKey;
};
std::atomic<size_t> gOutstanding{0};
std::mutex gMutex;
std::unordered_map<void *, CapturedMouseDown> gMouseDowns;
std::unordered_map<void *, id> gMonitors;
std::unordered_map<void *, std::vector<std::shared_ptr<PromiseRequest>>> gRequests;

bool ReadHandle(napi_env env, napi_value value, void **handle) {
  bool isBuffer = false;
  void *data = nullptr;
  size_t length = 0;
  if (napi_is_buffer(env, value, &isBuffer) != napi_ok || !isBuffer || napi_get_buffer_info(env, value, &data, &length) != napi_ok || length != sizeof(void *))
    return false;
  *handle = *reinterpret_cast<void **>(data);
  return *handle != nullptr;
}

bool ReadView(napi_env env, napi_value value, NSView **view) {
  void *handle = nullptr;
  if (!ReadHandle(env, value, &handle)) return false;
  *view = (__bridge NSView *)handle;
  return *view != nil && (*view).window != nil;
}

bool ReadString(napi_env env, napi_value value, std::string *out, size_t maxBytes = 1024) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length == 0 || length > maxBytes) return false;
  out->resize(length + 1);
  if (napi_get_value_string_utf8(env, value, out->data(), out->size(), &length) != napi_ok) return false;
  out->resize(length);
  return true;
}

NSString *BasenameArgument(napi_env env, napi_value value) {
  std::string bytes;
  if (!ReadString(env, value, &bytes)) return nil;
  NSString *name = [[NSString alloc] initWithBytes:bytes.data() length:bytes.size() encoding:NSUTF8StringEncoding];
  if (!name.length || [name containsString:@"/"] || [name containsString:@"\\"] || [name isEqualToString:@"."] || [name isEqualToString:@".."] ||
      [name containsString:@"\n"] || [name containsString:@"\r"])
    return nil;
  return name;
}

void FinishRequest(const std::shared_ptr<PromiseRequest> &request, NSError *error) {
  if (!request || request->completed.exchange(true)) return;
  {
    std::lock_guard<std::mutex> lock(gMutex);
    auto found = gRequests.find(request->windowKey);
    if (found != gRequests.end()) {
      auto &requests = found->second;
      requests.erase(std::remove_if(requests.begin(), requests.end(), [&](const auto &candidate) { return candidate.get() == request.get(); }), requests.end());
      if (requests.empty()) gRequests.erase(found);
    }
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    if (request->completion) request->completion(error);
    request->completion = nil;
    if (error && request->cancelCallback) {
      napi_handle_scope scope;
      if (napi_open_handle_scope(request->env, &scope) == napi_ok) {
        napi_value callback, global, reason, ignored;
        napi_get_reference_value(request->env, request->cancelCallback, &callback);
        napi_get_global(request->env, &global);
        if (error.code == 6)
          napi_get_null(request->env, &reason);
        else
          napi_create_string_utf8(request->env, error.localizedDescription.UTF8String ?: "File promise cancelled", NAPI_AUTO_LENGTH, &reason);
        napi_make_callback(request->env, nullptr, global, callback, 1, &reason, &ignored);
        napi_close_handle_scope(request->env, scope);
      }
    }
    request->provider = nil;
    request->delegate = nil;
    request->dragSource = nil;
    if (request->callback) {
      napi_delete_reference(request->env, request->callback);
      request->callback = nullptr;
    }
    if (request->cancelCallback) {
      napi_delete_reference(request->env, request->cancelCallback);
      request->cancelCallback = nullptr;
    }
    gOutstanding.fetch_sub(1);
  });
}

void InvokeRenderer(const std::shared_ptr<PromiseRequest> &request) {
  if (request->completed.load() || !request->callback || !request->completion) return;
  napi_handle_scope scope;
  if (napi_open_handle_scope(request->env, &scope) != napi_ok) {
    FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise" code:1 userInfo:nil]);
    return;
  }
  napi_value callback, global, pathValue, token, done;
  napi_get_reference_value(request->env, request->callback, &callback);
  std::string path(request->destination.path.UTF8String ?: "");
  napi_create_string_utf8(request->env, path.c_str(), path.size(), &pathValue);
  auto *holder = new std::shared_ptr<PromiseRequest>(request);
  napi_create_external(
      request->env, holder, [](napi_env, void *data, void *) { delete static_cast<std::shared_ptr<PromiseRequest> *>(data); }, nullptr, &token);
  napi_create_function(
      request->env, "completeFilePromise", NAPI_AUTO_LENGTH,
      [](napi_env env, napi_callback_info info) -> napi_value {
        size_t count = 2;
        napi_value argv[2];
        napi_get_cb_info(env, info, &count, argv, nullptr, nullptr);
        napi_valuetype type;
        bool failed = false;
        if (count && napi_typeof(env, argv[0], &type) == napi_ok && type != napi_undefined && type != napi_null) failed = true;
        void *data = nullptr;
        if (count > 1) napi_get_value_external(env, argv[1], &data);
        if (data)
          FinishRequest(*static_cast<std::shared_ptr<PromiseRequest> *>(data),
                        failed ? [NSError errorWithDomain:@"bigbud.file-promise" code:2 userInfo:nil] : nil);
        napi_value result;
        napi_get_undefined(env, &result);
        return result;
      },
      nullptr, &done);
  // The token owns the request until the JS completion closure settles.
  napi_get_global(request->env, &global);
  napi_value args[] = {pathValue, done, token};
  napi_value ignored;
  if (napi_make_callback(request->env, nullptr, global, callback, 3, args, &ignored) != napi_ok) {
    napi_value pending;
    napi_get_and_clear_last_exception(request->env, &pending);
    FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise"
                                               code:10
                                           userInfo:@{NSLocalizedDescriptionKey : @"Finder destination handler failed"}]);
  }
  napi_close_handle_scope(request->env, scope);
}
} // namespace

@implementation BBFilePromiseDelegate
- (NSOperationQueue *)operationQueueForFilePromiseProvider:(NSFilePromiseProvider *)provider {
  return [NSOperationQueue mainQueue];
}
- (NSString *)filePromiseProvider:(NSFilePromiseProvider *)provider fileNameForType:(NSString *)type {
  return self.displayName;
}
- (void)filePromiseProvider:(NSFilePromiseProvider *)provider writePromiseToURL:(NSURL *)url completionHandler:(void (^)(NSError *))completionHandler {
  self.writeHandler(url, completionHandler);
}
@end

napi_value SetupWindow(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSView *view = nil;
  if (argc != 1 || !ReadView(env, argv[0], &view)) return nullptr;
  void *key = (__bridge void *)view;
  {
    std::lock_guard<std::mutex> lock(gMutex);
    if (gMonitors.count(key)) {
      napi_value yes;
      napi_get_boolean(env, true, &yes);
      return yes;
    }
  }
  __weak NSView *weakView = view;
  id monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown
                                                     handler:^NSEvent *(NSEvent *event) {
                                                       NSView *target = weakView;
                                                       if (target && event.window == target.window && event.window) {
                                                         std::lock_guard<std::mutex> lock(gMutex);
                                                         gMouseDowns[key] = {event, CACurrentMediaTime()};
                                                       }
                                                       return event;
                                                     }];
  if (!monitor) return nullptr;
  {
    std::lock_guard<std::mutex> lock(gMutex);
    gMonitors[key] = monitor;
  }
  napi_value yes;
  napi_get_boolean(env, true, &yes);
  return yes;
}

napi_value CloseWindow(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void *key = nullptr;
  if (argc != 1 || !ReadHandle(env, argv[0], &key)) return nullptr;
  id monitor = nil;
  std::vector<std::shared_ptr<PromiseRequest>> requests;
  {
    std::lock_guard<std::mutex> lock(gMutex);
    monitor = gMonitors[key];
    gMonitors.erase(key);
    gMouseDowns.erase(key);
    BBTakePendingWebDragData(key);
    BBTakePendingDragImage(key);
    auto found = gRequests.find(key);
    if (found != gRequests.end()) {
      requests = std::move(found->second);
      gRequests.erase(found);
    }
  }
  if (monitor) [NSEvent removeMonitor:monitor];
  for (const auto &request : requests)
    FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise"
                                               code:9
                                           userInfo:@{NSLocalizedDescriptionKey : @"Window closed during file promise"}]);
  napi_value yes;
  napi_get_boolean(env, true, &yes);
  return yes;
}

napi_value StartFilePromise(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  NSView *view = nil;
  NSString *name = argc == 5 ? BasenameArgument(env, argv[1]) : nil;
  std::string kind;
  napi_valuetype type;
  // Taken before any refusal, so one drag's in-app data or row image can never ride on a later drag.
  void *pendingKey = nullptr;
  const bool hasKey = argc && ReadHandle(env, argv[0], &pendingKey);
  NSData *webCustomData = hasKey ? BBTakePendingWebDragData(pendingKey) : nil;
  BBPendingDragImage *dragImage = hasKey ? BBTakePendingDragImage(pendingKey) : nil;
  if (argc != 5 || !ReadView(env, argv[0], &view) || !name || napi_typeof(env, argv[2], &type) != napi_ok || type != napi_string ||
      napi_typeof(env, argv[3], &type) != napi_ok || type != napi_function || napi_typeof(env, argv[4], &type) != napi_ok || type != napi_function ||
      !ReadString(env, argv[2], &kind, 32) || (kind != "file" && kind != "directory"))
    return nullptr;
  if (!BBLeftMouseButtonIsDown()) {
    // Released while main was still preparing the drag: a session begun from that stale mouse-down
    // would stick to the pointer. Nothing went wrong, so the drag is cancelled without a reason.
    {
      std::lock_guard<std::mutex> lock(gMutex);
      gMouseDowns.erase((__bridge void *)view);
    }
    return BBCancelFilePromiseSilently(env, argv[4]);
  }
  NSEvent *event = nil;
  {
    std::lock_guard<std::mutex> lock(gMutex);
    auto found = gMouseDowns.find((__bridge void *)view);
    if (found == gMouseDowns.end() || CACurrentMediaTime() - found->second.capturedAt > kMouseEventLifetimeSeconds ||
        found->second.event.window != view.window) {
      if (found != gMouseDowns.end()) gMouseDowns.erase(found);
      napi_value no;
      napi_get_boolean(env, false, &no);
      return no;
    }
    event = found->second.event;
    gMouseDowns.erase(found);
  }
  if (gOutstanding.fetch_add(1) >= 32) {
    gOutstanding.fetch_sub(1);
    napi_value no;
    napi_get_boolean(env, false, &no);
    return no;
  }
  auto request = std::make_shared<PromiseRequest>();
  request->env = env;
  request->windowKey = (__bridge void *)view;
  if (napi_create_reference(env, argv[3], 1, &request->callback) != napi_ok || napi_create_reference(env, argv[4], 1, &request->cancelCallback) != napi_ok) {
    if (request->callback) napi_delete_reference(env, request->callback);
    if (request->cancelCallback) napi_delete_reference(env, request->cancelCallback);
    gOutstanding.fetch_sub(1);
    return nullptr;
  }
  NSString *fileType = kind == "directory" ? @"public.folder" : @"public.data";
  BBFilePromiseDelegate *delegate = [BBFilePromiseDelegate new];
  delegate.displayName = name;
  request->delegate = delegate;
  BBInAppFilePromiseProvider *provider = [[BBInAppFilePromiseProvider alloc] initWithFileType:fileType delegate:delegate];
  provider.webCustomData = webCustomData;
  request->provider = provider;
  if (!request->provider) {
    napi_delete_reference(env, request->callback);
    napi_delete_reference(env, request->cancelCallback);
    gOutstanding.fetch_sub(1);
    return nullptr;
  }
  {
    std::lock_guard<std::mutex> lock(gMutex);
    gRequests[request->windowKey].push_back(request);
  }
  delegate.writeHandler = ^(NSURL *url, void (^completion)(NSError *)) {
    bool expected = false;
    if (!url.isFileURL || request->completed.load() || !request->writeStarted.compare_exchange_strong(expected, true)) {
      completion([NSError errorWithDomain:@"bigbud.file-promise" code:4 userInfo:@{NSLocalizedDescriptionKey : @"Invalid or duplicate file-promise request"}]);
      return;
    }
    request->destination = url;
    request->completion = [completion copy];
    std::weak_ptr<PromiseRequest> weakRequest = request;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kPromiseTimeoutSeconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (const auto pending = weakRequest.lock())
        FinishRequest(pending, [NSError errorWithDomain:@"bigbud.file-promise"
                                                   code:5
                                               userInfo:@{NSLocalizedDescriptionKey : @"Finder file promise timed out"}]);
    });
    dispatch_async(dispatch_get_main_queue(), ^{
      InvokeRenderer(request);
    });
  };
  NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:request->provider];
  BBSetDraggingItemImage(item, view, event, fileType, dragImage);
  BBFilePromiseDragSource *source = [BBFilePromiseDragSource new];
  request->dragSource = source;
  source.ended = ^(NSDragOperation operation, NSPoint screenPoint) {
    if (request->writeStarted.load()) return;
    // A drop on bigbud itself was taken by the web content; no promised file will be requested.
    if (operation == NSDragOperationNone || BBDragEndedInsideApp(screenPoint)) {
      FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise" code:6 userInfo:@{NSLocalizedDescriptionKey : @"Drag cancelled"}]);
      return;
    }
    // Finder can accept the drag before asking the promise provider for its bytes.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kAcceptedDropGraceSeconds * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      if (!request->writeStarted.load())
        FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise"
                                                   code:8
                                               userInfo:@{NSLocalizedDescriptionKey : @"Finder did not request the promised file"}]);
    });
  };
  NSDraggingSession *session = nil;
  @try {
    session = [view beginDraggingSessionWithItems:@[ item ] event:event source:source];
  } @catch (NSException *exception) {
    session = nil;
  }
  if (!session) {
    FinishRequest(request, [NSError errorWithDomain:@"bigbud.file-promise" code:7 userInfo:nil]);
    napi_value no;
    napi_get_boolean(env, false, &no);
    return no;
  }
  napi_value yes;
  napi_get_boolean(env, true, &yes);
  return yes;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"setupWindow", nullptr, SetupWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"closeWindow", nullptr, CloseWindow, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"startFilePromise", nullptr, StartFilePromise, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"publishMacPromisedItem", nullptr, PublishMacPromisedItem, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setPendingWebDragData", nullptr, SetPendingWebDragData, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"setPendingDragImage", nullptr, SetPendingDragImage, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  AddMacFilePromiseProofExport(env, exports);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
