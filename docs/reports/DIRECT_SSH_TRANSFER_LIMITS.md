# Direct SSH transfer limits

Direct SSH is the fallback for a host without the bigbud transfer agent. It uses chunked owner operations, not a system `rsync` executable, and does not perform delta transfer.

- The limit is **256 MiB per file**, including files inside a folder. Install the agent to transfer larger files.
- For folder or large-file drops onto a remote terminal, install or update the bigbud agent. Direct SSH does not stage these drops in the workspace as a substitute for private terminal storage. To copy files into the workspace instead, drop them on a folder in the Files panel.
- Uploads checkpoint the owner's `upload_id`. On resume, bigbud checks completed staged files before skipping them. A private marker identifies a published folder when a rename or its acknowledgement was interrupted.
- A name collision normally selects another name instead of overwriting or merging. The Direct SSH rename is not an atomic no-replace operation on every host. If a directory appears between the destination check and the move, check the actual path in the warning. Use the agent route when atomic publication is required.
- If a restarted transfer cannot confirm what was published, check the destination before retrying; lack of an acknowledgement does not mean the file was not saved.

The production-owner create-and-patch entry check passed on Debian 13 and on a disposable Alpine 3.22 Docker target. That does not qualify every transfer scenario on either platform. See the [release qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md) for what was actually tested.
