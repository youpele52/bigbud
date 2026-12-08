#import <AppKit/AppKit.h>
#include <node_api.h>

/** A snapshot of the dragged Files panel row and where that row sits in the window's content. */
@interface BBPendingDragImage : NSObject
@property(nonatomic, strong) NSImage *image;
/** In points from the top-left corner of the web content, as the renderer measured the row. */
@property(nonatomic) NSRect rowRect;
@end

/** Decodes a PNG snapshot shown at `logicalSize` points; nil for anything else or an odd size. */
NSImage *BBDecodeDragImage(NSData *png, NSSize logicalSize);
/** The row snapshot set for this window's next file promise, removed as it is returned. */
BBPendingDragImage *BBTakePendingDragImage(void *windowKey);
/**
 * Where the row lies in `view`, so its snapshot starts exactly over the row like an HTML drag
 * image. False when the row is not inside the view or the mouse did not go down on it.
 */
BOOL BBDragImageFrame(NSRect rowRect, NSRect viewBounds, BOOL flipped, NSPoint mouseDownInView, NSRect *frame);
/** Gives the dragging item the row snapshot, or the generic file or folder icon without one. */
void BBSetDraggingItemImage(NSDraggingItem *item, NSView *view, NSEvent *mouseDown, NSString *fileType, BBPendingDragImage *pending);
napi_value SetPendingDragImage(napi_env env, napi_callback_info info);
