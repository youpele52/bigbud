#import <Foundation/Foundation.h>
#include <fcntl.h>
#include <node_api.h>
#include <string>
#include <sys/stat.h>
#include <unistd.h>

namespace {
bool ReadPublishString(napi_env env, napi_value value, std::string *out, size_t maxBytes) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok || length == 0 || length > maxBytes) return false;
  out->resize(length + 1);
  if (napi_get_value_string_utf8(env, value, out->data(), out->size(), &length) != napi_ok) return false;
  out->resize(length);
  return true;
}
} // namespace

napi_value PublishMacPromisedItem(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  std::string stageRoot;
  std::string sourceName;
  std::string exactDestination;
  if (argc != 3 || !ReadPublishString(env, argv[0], &stageRoot, 4096) || !ReadPublishString(env, argv[1], &sourceName, 255) ||
      !ReadPublishString(env, argv[2], &exactDestination, 4096))
    return nullptr;

  NSString *destination = [[NSString alloc] initWithBytes:exactDestination.data() length:exactDestination.size() encoding:NSUTF8StringEncoding];
  NSString *source = [[NSString alloc] initWithBytes:sourceName.data() length:sourceName.size() encoding:NSUTF8StringEncoding];
  if (!destination.isAbsolutePath || !source.length || [source containsString:@"/"] || [source isEqualToString:@"."] || [source isEqualToString:@".."] ||
      [source containsString:@"\\"] || [source containsString:@"\n"] || [source containsString:@"\r"])
    return nullptr;

  NSString *parent = destination.stringByDeletingLastPathComponent;
  int sourceDir = open(stageRoot.c_str(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  int destinationDir = open(parent.fileSystemRepresentation, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (sourceDir < 0 || destinationDir < 0) {
    if (sourceDir >= 0) close(sourceDir);
    if (destinationDir >= 0) close(destinationDir);
    return nullptr;
  }

  struct stat sourceStat;
  bool valid = fstatat(sourceDir, sourceName.c_str(), &sourceStat, AT_SYMLINK_NOFOLLOW) == 0 && (S_ISREG(sourceStat.st_mode) || S_ISDIR(sourceStat.st_mode));
  if (!valid) {
    close(sourceDir);
    close(destinationDir);
    return nullptr;
  }

  int result = renameatx_np(sourceDir, sourceName.c_str(), destinationDir, destination.lastPathComponent.fileSystemRepresentation, RENAME_EXCL);
  int savedError = errno;
  close(sourceDir);
  close(destinationDir);
  if (result != 0) {
    napi_value error;
    napi_value message;
    std::string text = "Atomic no-replace publish failed (errno " + std::to_string(savedError) + ")";
    napi_create_string_utf8(env, text.c_str(), text.size(), &message);
    napi_create_error(env, nullptr, message, &error);
    napi_throw(env, error);
    return nullptr;
  }
  napi_value yes;
  napi_get_boolean(env, true, &yes);
  return yes;
}
