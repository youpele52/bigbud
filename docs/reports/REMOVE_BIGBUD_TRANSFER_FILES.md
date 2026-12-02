# Remove bigbud transfer files

> **Qualification status: pending.** Packaged Finder verification of cleanup has not been completed. Do not treat this procedure as release-qualified until the corresponding row in the [qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md) is complete.

Use the application's **Remove bigbud transfer files** action to request cleanup of bigbud-managed transfer files. Confirm the action in the application when prompted. This cleanup is scoped to transfer data managed by bigbud; it is not a general-purpose remote file deletion tool and does not remove files published at the destination.

You do not need to cancel a transfer to clean up other jobs. After confirmation, bigbud processes its cleanup queue and keeps the staging data of paused and running jobs. A finished job that was never queued is not removed by this action. The action does not scan the host for hidden transfer directories. If it cannot verify a cleanup record, it leaves it alone and reports that cleanup was incomplete. Do not manually delete hidden staging directories: that can invalidate resume state.

The packaged macOS Finder flow—including cleanup while a paused job exists—still requires manual verification. Consult the qualification matrix for current evidence status.
