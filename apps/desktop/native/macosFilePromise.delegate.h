#import <AppKit/AppKit.h>

@interface BBFilePromiseDelegate : NSObject <NSFilePromiseProviderDelegate>
@property(nonatomic, copy) NSString *displayName;
@property(nonatomic, copy) void (^writeHandler)(NSURL *, void (^)(NSError *));
@end
