use super::*;

pub(super) fn dispatch(
    sessions: &Mutex<AgentSession>,
    writer: &Writer,
    peer: Option<crate::service_lease::Peer>,
    frame: v1::Frame,
) -> io::Result<()> {
    let prepared = match peer {
        Some(peer) => sessions
            .lock()
            .map_err(|_| io::Error::other("agent session poisoned"))?
            .prepare_service_lease(
                frame
                    .payload
                    .ok_or_else(|| io::Error::other("missing payload"))?,
                peer,
            ),
        None => Err(crate::SessionError::ServiceLeaseUnavailable),
    };
    match prepared {
        Ok(work) => write_responses(writer, vec![work.execute()])?,
        Err(error) => write_protocol_error(writer, &error)?,
    }
    Ok(())
}
