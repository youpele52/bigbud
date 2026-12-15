#import <Network/Network.h>
#import <stdatomic.h>

int maintenance_network_cost(void) {
    @autoreleasepool {
        nw_path_monitor_t monitor = nw_path_monitor_create();
        if (!monitor) return -1;
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block atomic_int cost = -1;
        nw_path_monitor_set_queue(monitor, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            if (nw_path_get_status(path) == nw_path_status_satisfied) {
                atomic_store(&cost, nw_path_is_expensive(path) || nw_path_is_constrained(path));
            }
            dispatch_semaphore_signal(ready);
        });
        nw_path_monitor_start(monitor);
        long timeout = dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC));
        nw_path_monitor_cancel(monitor);
        return timeout ? -1 : atomic_load(&cost);
    }
}
