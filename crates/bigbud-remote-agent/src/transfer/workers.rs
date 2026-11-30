use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;

use super::{MAX_OPEN_TRANSFERS_PER_SESSION, TransferFlow};

const MAX_FILE_WORKERS_PER_TRANSFER: usize = 4;
const MAX_FILE_WORKERS_PER_SESSION: usize =
    MAX_OPEN_TRANSFERS_PER_SESSION * MAX_FILE_WORKERS_PER_TRANSFER;

struct Worker {
    transfer_id: [u8; 16],
    index: u32,
    flow: TransferFlow,
    cancelled: Arc<AtomicBool>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct TransferWorkers {
    running: Vec<Worker>,
}

impl TransferWorkers {
    pub fn spawn(
        &mut self,
        transfer_id: [u8; 16],
        index: u32,
        flow: TransferFlow,
        work: impl FnOnce(Arc<AtomicBool>) + Send + 'static,
    ) -> io::Result<()> {
        self.reap_finished();
        if self.running.len() >= MAX_FILE_WORKERS_PER_SESSION
            || self
                .running
                .iter()
                .filter(|worker| worker.transfer_id == transfer_id)
                .count()
                >= MAX_FILE_WORKERS_PER_TRANSFER
            || self
                .running
                .iter()
                .any(|worker| worker.transfer_id == transfer_id && worker.index == index)
        {
            return Err(io::Error::other("transfer worker capacity is full"));
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_cancelled = Arc::clone(&cancelled);
        let handle = std::thread::Builder::new()
            .name("bigbud-transfer".to_owned())
            .spawn(move || work(worker_cancelled))?;
        self.running.push(Worker {
            transfer_id,
            index,
            flow,
            cancelled,
            handle,
        });
        Ok(())
    }

    pub fn cancel(&mut self, transfer_id: &[u8; 16]) -> bool {
        let mut found = false;
        for worker in &self.running {
            if &worker.transfer_id == transfer_id {
                worker.cancelled.store(true, Ordering::Release);
                worker.flow.cancel();
                found = true;
            }
        }
        found
    }

    pub fn cancel_and_join(&mut self) {
        for worker in &self.running {
            worker.cancelled.store(true, Ordering::Release);
            worker.flow.cancel();
        }
        for worker in self.running.drain(..) {
            let _joined = worker.handle.join();
        }
    }

    fn reap_finished(&mut self) {
        let (finished, running): (Vec<_>, Vec<_>) = std::mem::take(&mut self.running)
            .into_iter()
            .partition(|worker| worker.handle.is_finished());
        self.running = running;
        for worker in finished {
            let _joined = worker.handle.join();
        }
    }
}

impl Drop for TransferWorkers {
    fn drop(&mut self) {
        self.cancel_and_join();
    }
}

#[cfg(test)]
#[path = "workers.tests.rs"]
mod tests;
