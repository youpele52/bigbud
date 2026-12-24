use super::{Service, engine::Source, string_field, write_event};
use crate::recognition::cache;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::Duration;

pub(super) struct Preloader {
    pending: Arc<Mutex<Option<Source>>>,
    wake: mpsc::SyncSender<()>,
    done: mpsc::Receiver<()>,
    join: thread::JoinHandle<()>,
}

impl Preloader {
    fn start(output: super::Output) -> std::io::Result<Self> {
        let pending = Arc::new(Mutex::new(None));
        let next = Arc::clone(&pending);
        let (wake, requests) = mpsc::sync_channel(1);
        let (finished, done) = mpsc::sync_channel(1);
        let join = thread::Builder::new()
            .name("voice-preload".into())
            .spawn(move || {
                while requests.recv().is_ok() {
                    let request = next.lock().ok().and_then(|mut slot| slot.take());
                    if let Some(Source::Local(path, id, epoch)) = request
                        && cache::load(&path, id, epoch).is_ok()
                    {
                        write_event(&output, json!({"type":"preloaded","model":id}));
                    }
                }
                let _sent = finished.send(());
            })?;
        Ok(Self {
            pending,
            wake,
            done,
            join,
        })
    }

    fn queue(&self, source: Source) {
        if let Ok(mut slot) = self.pending.lock() {
            *slot = Some(source);
            // A queued wake already covers the latest selection. Preloading is best effort.
            let _wake = self.wake.try_send(());
        }
    }

    pub(super) fn shutdown(self) {
        cache::release();
        drop(self.wake);
        if self.done.recv_timeout(Duration::from_millis(500)).is_ok() {
            let _joined = self.join.join();
        }
    }
}

impl Service {
    pub(super) fn preload(&mut self, value: &Value) {
        self.reap_finished();
        if self.state.active.is_some() {
            return;
        }
        let Ok(id) = string_field(value, "model", 128) else {
            return;
        };
        if !self.state.found.contains_key(id.as_str()) {
            return;
        }
        let Some(root) = self.state.root.as_deref() else {
            return;
        };
        let Ok(source) = Source::resolve(self, root, &id) else {
            return;
        };
        if self.preloader.is_none() {
            self.preloader = Preloader::start(self.output.clone()).ok();
        }
        if let Some(loader) = &self.preloader {
            loader.queue(source);
        }
    }
}
