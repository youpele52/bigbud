//! Input bookkeeping carried across an in-place upgrade: a client may reconcile or repeat a
//! sequence it sent to the previous program, and must get the same answer.

use super::*;

/// One settled input record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputRecordTransfer {
    pub sequence: u64,
    pub digest: [u8; 32],
    pub outcome: InputOutcome,
    /// Time since it settled; the retention window continues instead of restarting.
    pub age: Duration,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputTransfer {
    pub identity: Vec<u8>,
    pub high_water: u64,
    pub expired_through: u64,
    pub fenced: bool,
    pub records: Vec<InputRecordTransfer>,
    pub receipt: Option<InputReceipt>,
}

/// True when no input or query reply is queued or being written in this process.
pub fn input_idle() -> bool {
    INPUT_BYTES.load(Ordering::Acquire) == 0
}

impl InputWriter {
    /// `None` while any input is unsettled: its outcome would be unknown to the next program.
    pub(crate) fn export(&self) -> Option<InputTransfer> {
        let ledger = self.shared.ledger.lock().ok()?;
        if ledger.pending != 0 {
            return None;
        }
        let now = Instant::now();
        let records = ledger
            .records
            .iter()
            .map(|(sequence, record)| {
                record.completed.map(|at| InputRecordTransfer {
                    sequence: *sequence,
                    digest: record.digest,
                    outcome: record.outcome,
                    age: now.saturating_duration_since(at),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        Some(InputTransfer {
            identity: self.identity.clone(),
            high_water: ledger.high_water,
            expired_through: ledger.expired_through,
            fenced: ledger.fenced,
            records,
            receipt: ledger.receipt.0,
        })
    }

    pub(crate) fn adopt(
        transfer: InputTransfer,
        write: impl FnMut(&[u8]) -> io::Result<usize> + Send + 'static,
    ) -> io::Result<Self> {
        let mut ledger = Ledger::new()?;
        ledger.high_water = transfer.high_water;
        ledger.expired_through = transfer.expired_through;
        ledger.fenced = transfer.fenced;
        ledger.receipt.0 = transfer.receipt;
        let now = Instant::now();
        // Newest first: when this program allows fewer records, the oldest count as expired.
        for record in transfer.records.into_iter().rev() {
            if !reserve(&LEDGER_BYTES, ENTRY_COST) {
                ledger.expired_through = ledger.expired_through.max(record.sequence);
                break;
            }
            ledger.records.insert(
                record.sequence,
                Record {
                    digest: record.digest,
                    outcome: record.outcome,
                    // An age beyond this machine's uptime cannot be represented; restart it.
                    completed: Some(now.checked_sub(record.age).unwrap_or(now)),
                },
            );
        }
        Self::start_with(transfer.identity, ledger, write)
    }
}
