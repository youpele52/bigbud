#import "macosFilePromise.dragImage.h"
#import "macosFilePromise.inApp.h"
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <cmath>
#include <mutex>
#include <unordered_map>

namespace {
constexpr size_t kMaxPngBytes = 8 * 1024 * 1024;
// Looser than the desktop app's own bounds (`finderPromiseDragImage.ts`), which decide the rect.
constexpr double kMaxWidthPoints = 8192;
constexpr double kMaxHeightPoints = 400;
constexpr NSInteger kMaxPixelsWide = 16384;
constexpr NSInteger kMaxPixelsHigh = 1024;
// The snapshot includes the panel behind the row, which an HTML drag image leaves clear.
constexpr CGFloat kDragImageAlpha = 0.75;
constexpr CGFloat kMouseDownSlackPoints = 2;
// The row's `rounded-md` corners, which the square snapshot would otherwise fill in.
constexpr CGFloat kDragImageCornerRadius = 6;
const unsigned char kPngSignature[] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
std::mutex gDragImageMutex;
std::unordered_map<void *, BBPendingDragImage *> gPendingDragImages;

bool ReadFiniteDouble(napi_env env, napi_value value, double *out) {
  return napi_get_value_double(env, value, out) == napi_ok && std::isfinite(*out);
}
} // namespace

@implementation BBPendingDragImage
@end

NSImage *BBDecodeDragImage(NSData *png, NSSize logicalSize) {
  if (png.length < sizeof(kPngSignature) || png.length > kMaxPngBytes || memcmp(png.bytes, kPngSignature, sizeof(kPngSignature)) != 0) return nil;
  if (!(logicalSize.width >= 1) || !(logicalSize.height >= 1) || logicalSize.width > kMaxWidthPoints || logicalSize.height > kMaxHeightPoints) return nil;
  NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:png];
  if (!rep || rep.pixelsWide < 1 || rep.pixelsHigh < 1 || rep.pixelsWide > kMaxPixelsWide || rep.pixelsHigh > kMaxPixelsHigh) return nil;
  rep.size = logicalSize;
  NSImage *image = [[NSImage alloc] initWithSize:logicalSize];
  [image addRepresentation:rep];
  return image;
}

BBPendingDragImage *BBTakePendingDragImage(void *windowKey) {
  std::lock_guard<std::mutex> lock(gDragImageMutex);
  auto found = gPendingDragImages.find(windowKey);
  if (found == gPendingDragImages.end()) return nil;
  BBPendingDragImage *pending = found->second;
  gPendingDragImages.erase(found);
  return pending;
}

BOOL BBDragImageFrame(NSRect rowRect, NSRect viewBounds, BOOL flipped, NSPoint mouseDownInView, NSRect *frame) {
  const CGFloat y = flipped ? NSMinY(viewBounds) + NSMinY(rowRect) : NSMaxY(viewBounds) - NSMaxY(rowRect);
  const NSRect candidate = NSMakeRect(NSMinX(viewBounds) + NSMinX(rowRect), y, NSWidth(rowRect), NSHeight(rowRect));
  if (NSIsEmptyRect(candidate) || !NSContainsRect(NSInsetRect(viewBounds, -1, -1), candidate)) return NO;
  // Only the row the user pressed is ever shown: a rect elsewhere in the window is not a row drag.
  if (!NSPointInRect(mouseDownInView, NSInsetRect(candidate, -kMouseDownSlackPoints, -kMouseDownSlackPoints))) return NO;
  *frame = candidate;
  return YES;
}

void BBSetDraggingItemImage(NSDraggingItem *item, NSView *view, NSEvent *mouseDown, NSString *fileType, BBPendingDragImage *pending) {
  NSPoint point = mouseDown.locationInWindow;
  NSRect frame;
  if (pending.image && BBDragImageFrame(pending.rowRect, view.bounds, view.isFlipped, [view convertPoint:point fromView:nil], &frame)) {
    NSImage *row = pending.image;
    NSImage *ghost = [NSImage imageWithSize:frame.size
                                    flipped:NO
                             drawingHandler:^BOOL(NSRect bounds) {
                               [[NSBezierPath bezierPathWithRoundedRect:bounds xRadius:kDragImageCornerRadius yRadius:kDragImageCornerRadius] addClip];
                               [row drawInRect:bounds fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:kDragImageAlpha];
                               return YES;
                             }];
    [item setDraggingFrame:frame contents:ghost];
    return;
  }
  NSImage *icon = [[NSWorkspace sharedWorkspace] iconForContentType:[UTType typeWithIdentifier:fileType]];
  [item setDraggingFrame:NSMakeRect(point.x - 32, point.y - 32, 64, 64) contents:icon];
}

// setPendingDragImage(windowHandle) clears; (windowHandle, png, x, y, width, height) sets the row
// snapshot that the next startFilePromise for that window shows. Returns whether one is pending.
napi_value SetPendingDragImage(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value argv[6];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  void *key = nullptr;
  if ((argc != 1 && argc != 6) || !BBReadWindowKey(env, argv[0], &key)) return nullptr;
  BBPendingDragImage *pending = nil;
  bool isBuffer = false;
  void *bytes = nullptr;
  size_t length = 0;
  double x = 0, y = 0, width = 0, height = 0;
  if (argc == 6 && napi_is_buffer(env, argv[1], &isBuffer) == napi_ok && isBuffer && napi_get_buffer_info(env, argv[1], &bytes, &length) == napi_ok &&
      length <= kMaxPngBytes && ReadFiniteDouble(env, argv[2], &x) && ReadFiniteDouble(env, argv[3], &y) && ReadFiniteDouble(env, argv[4], &width) &&
      ReadFiniteDouble(env, argv[5], &height) && x >= 0 && y >= 0) {
    NSImage *image = BBDecodeDragImage([NSData dataWithBytes:bytes length:length], NSMakeSize(width, height));
    if (image) {
      pending = [BBPendingDragImage new];
      pending.image = image;
      pending.rowRect = NSMakeRect(x, y, width, height);
    }
  }
  {
    std::lock_guard<std::mutex> lock(gDragImageMutex);
    if (pending)
      gPendingDragImages[key] = pending;
    else
      gPendingDragImages.erase(key);
  }
  napi_value result;
  napi_get_boolean(env, pending != nil, &result);
  return result;
}
