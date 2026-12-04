mod connection;
mod frame;
mod generated;
pub mod organization;
mod owner_link;
mod owner_session;
pub mod process_identity;
mod supervisor;
mod suspended_time;
pub mod system_monitor;

pub use connection::{ConnectionAction, ConnectionState, TransportHealth};
pub use frame::{FrameError, read_frame, write_frame};
pub use generated::monitor_v1;
pub use generated::v1;
pub use owner_link::{LINK_REPORT_PROTOCOL_MINOR, LinkTiming};
pub use owner_session::{OwnerSession, SessionResult, error_frame, recovery_frame};
pub use supervisor::{
    ConsumerState, Delivery, Limits, RecoveryAction, Supervisor, SupervisorError,
    canonical_batch_id,
};
pub use suspended_time::{SuspendedTime, SuspendedTimeSource, read_system_suspended_millis};

pub const PROTOCOL_MAJOR: u32 = 1;
pub const PROTOCOL_MINOR: u32 = 5;
pub const DEFAULT_MAX_FRAME_BYTES: usize = 1024 * 1024;
