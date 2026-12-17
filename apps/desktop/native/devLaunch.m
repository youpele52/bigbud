#import <AppKit/AppKit.h>
#include <errno.h>
#include <signal.h>
#include <sys/event.h>
#include <sys/wait.h>
#include <unistd.h>

// Launch Services, not an SSH or terminal ancestor, must own the dev app's privacy prompts.
static NSRunningApplication *running;
static BOOL stopping;
static dispatch_source_t signals[3];
static dispatch_source_t parentExit;

static void terminateOwnedApp(NSRunningApplication *app) {
    pid_t pid = app.processIdentifier;
    if (pid <= 1 || app.terminated)
        return;
    [app terminate];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      // Electron can veto even forceTerminate. Never signal a different app reusing this PID.
      if (!app.terminated &&
          [app isEqual:[NSRunningApplication runningApplicationWithProcessIdentifier:pid]])
          kill(pid, SIGKILL);
    });
}

static void stop(void) {
    if (stopping)
        return;
    stopping = YES;
    if (running)
        terminateOwnedApp(running);
}

static void fail(const char *reason) {
    fprintf(stderr, "[dev-electron] %s\n", reason);
    exit(70);
}

static void observe(NSRunningApplication *app) {
    running = app;
    pid_t pid = app.processIdentifier;
    int queue = kqueue();
    struct kevent event;
    EV_SET(&event, pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT | NOTE_EXITSTATUS, 0, NULL);
    if (queue < 0 || kevent(queue, &event, 1, NULL, 0, NULL) < 0) {
        [app terminate];
        fail("Could not monitor the dev app.");
    }
    if (printf("%d\n", pid) < 0 || fflush(stdout) != 0 || stopping)
        terminateOwnedApp(app);
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      struct kevent result;
      int count;
      do {
          count = kevent(queue, NULL, 0, &result, 1, NULL);
      } while (count < 0 && errno == EINTR);
      if (count != 1 || (result.flags & EV_ERROR) || !(result.fflags & NOTE_EXITSTATUS)) {
          [app terminate];
          fail("Could not read the dev app's exit status.");
      }
      int status = (int)result.data;
      if (WIFEXITED(status))
          exit(WEXITSTATUS(status));
      if (WIFSIGNALED(status)) {
          printf("signal:%d\n", WTERMSIG(status));
          fflush(stdout);
      }
      exit(1);
    });
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 3)
            fail("Expected a dev app bundle and entry point.");
        const int watched[] = {SIGTERM, SIGINT, SIGHUP};
        signal(SIGPIPE, SIG_IGN);
        for (int i = 0; i < 3; i++) {
            signal(watched[i], SIG_IGN);
            signals[i] = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, watched[i], 0,
                                                dispatch_get_main_queue());
            dispatch_source_set_event_handler(signals[i], ^{
              stop();
            });
            dispatch_resume(signals[i]);
        }
        pid_t parent = getppid();
        if (parent <= 1)
            return 1;
        parentExit = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, parent, DISPATCH_PROC_EXIT,
                                            dispatch_get_main_queue());
        dispatch_source_set_event_handler(parentExit, ^{
          stop();
        });
        dispatch_resume(parentExit);
        if (getppid() != parent)
            return 1;

        NSWorkspaceOpenConfiguration *config = [NSWorkspaceOpenConfiguration configuration];
        config.createsNewApplicationInstance = YES;
        config.addsToRecentItems = NO;
        config.environment = NSProcessInfo.processInfo.environment;
        config.arguments =
            [NSProcessInfo.processInfo.arguments subarrayWithRange:NSMakeRange(2, argc - 2)];
        NSURL *bundle = [NSURL fileURLWithPath:@(argv[1])];
        [NSWorkspace.sharedWorkspace
            openApplicationAtURL:bundle
                   configuration:config
               completionHandler:^(NSRunningApplication *app, NSError *error) {
                 dispatch_async(dispatch_get_main_queue(), ^{
                   if (!app || error)
                       fail("Launch Services could not start the dev app.");
                   observe(app);
                 });
               }];
        dispatch_main();
    }
}
