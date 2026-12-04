#import "macosFilePromise.delegate.h"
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
#endif
} // namespace

void AddMacFilePromiseProofExport(napi_env env, napi_value exports) {
#ifdef BIGBUD_FILE_PROMISE_PROOF
  napi_property_descriptor property = {"writePromiseProof", nullptr, WritePromiseProof, nullptr, nullptr, nullptr, napi_default, nullptr};
  napi_define_properties(env, exports, 1, &property);
#else
  (void)env;
  (void)exports;
#endif
}
