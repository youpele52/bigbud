pub mod v1 {
    include!(concat!(env!("OUT_DIR"), "/bigbud.remote_agent.v1.rs"));
}

pub mod service_lease {
    pub mod v1 {
        include!(concat!(
            env!("OUT_DIR"),
            "/bigbud.remote_agent.service_lease.v1.rs"
        ));
    }
}

pub mod worker_v1 {
    include!(concat!(env!("OUT_DIR"), "/bigbud.worker.v1.rs"));
}

pub mod delivery_v1 {
    include!(concat!(env!("OUT_DIR"), "/bigbud.delivery.v1.rs"));
}

pub mod maintenance_v1 {
    include!(concat!(env!("OUT_DIR"), "/bigbud.maintenance.v1.rs"));
}

pub mod terminal_handoff_v1 {
    include!(concat!(env!("OUT_DIR"), "/bigbud.terminal_handoff.v1.rs"));
}
