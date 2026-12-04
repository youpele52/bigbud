pub(super) fn is_transfer_stage_name(name: &[u8]) -> bool {
    name.starts_with(b".bigbud-xfer-") || name.starts_with(b".bigbud-upload-")
}
