#import <AppKit/AppKit.h>
#include <node_api.h>

/**
 * A Finder file promise that also carries Chromium's web custom data, so a drop on bigbud's own
 * web content is read exactly like the Files panel's HTML drag. Finder ignores the extra type.
 */
@interface BBInAppFilePromiseProvider : NSFilePromiseProvider
@property(nonatomic, copy) NSData *webCustomData;
@end

@interface BBFilePromiseDragSource : NSObject <NSDraggingSource>
@property(nonatomic, copy) void (^ended)(NSDragOperation operation, NSPoint screenPoint);
@end

/** Reads the native window handle that names a window in every per-window hand-off. */
bool BBReadWindowKey(napi_env env, napi_value value, void **key);
/** Chromium's `DataTransfer` custom-data pickle holding one MIME type and its string value. */
NSData *BBWebCustomDataPickle(NSString *mimeType, NSString *value);
/** The web drag data set for this window's next file promise, removed as it is returned. */
NSData *BBTakePendingWebDragData(void *windowKey);
/** True when a drag ended over one of this app's own windows rather than Finder or another app. */
BOOL BBDragEndedInsideApp(NSPoint screenPoint);
/** Whether the left mouse button is held right now; a drag may only start while it is. */
BOOL BBLeftMouseButtonIsDown(void);
/** Proof builds only: 1 or 0 stands in for the real button, and a negative value reads it again. */
void BBSetLeftMouseButtonForProof(int state);
/** Calls `onCancel(null)`, the "nothing went wrong" cancel, and returns true to the caller. */
napi_value BBCancelFilePromiseSilently(napi_env env, napi_value onCancel);
napi_value SetPendingWebDragData(napi_env env, napi_callback_info info);
