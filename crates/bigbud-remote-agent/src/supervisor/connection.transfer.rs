use super::*;

pub(super) fn dispatch_transfer_preparation(
    prepared: Result<crate::TransferFilePreparation, crate::SessionError>,
    writer: &Writer,
    transfers: &mut crate::transfer::TransferWorkers,
) -> io::Result<()> {
    match prepared {
        Err(error) => write_protocol_error(writer, &error),
        Ok(crate::TransferFilePreparation::Respond(response)) => {
            write_responses(writer, vec![*response])
        }
        Ok(crate::TransferFilePreparation::Waiting) => Ok(()),
        Ok(crate::TransferFilePreparation::Stream(prepared)) => {
            let transfer_id = prepared.transfer_id();
            let index = prepared.index();
            let flow = prepared.flow();
            let stream_writer = Arc::clone(writer);
            transfers.spawn(transfer_id, index, flow, move |cancelled| {
                let _ = prepared.execute(&cancelled, &mut |frame| {
                    write_responses(&stream_writer, vec![frame]).is_ok()
                });
            })
        }
    }
}
