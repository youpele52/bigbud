# Remove bigbud transfer files

> **Qualification status: pending.** Packaged Finder verification of cleanup has not been completed. Do not treat this procedure as release-qualified until the corresponding row in the [qualification matrix](REMOTE_FILE_TRANSFER_QUALIFICATION.md) is complete.

Use the application's **Remove bigbud transfer files** action to request cleanup of bigbud-managed transfer files. Confirm the action in the application when prompted. This cleanup is scoped to transfer data managed by bigbud; it is not a general-purpose remote file deletion tool and does not remove files published at the destination.

Active or paused transfers may retain staging data needed to resume. Keep the application open and allow transfers to finish, or cancel them through the transfer controls before cleanup. Never manually delete hidden staging directories while a transfer may be active: doing so can invalidate resume state or interrupt publication.

The packaged macOS Finder flow—including cleanup while a paused job exists—still requires manual verification. Consult the qualification matrix for current evidence status.
