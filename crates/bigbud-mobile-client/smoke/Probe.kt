package smoke

import uniffi.bigbud_mobile_client.GatewayProbe
import uniffi.bigbud_mobile_client.ProbeException
import uniffi.bigbud_mobile_client.ProbeListener

// Run after the host has initialized the Android platform certificate verifier.
fun verifyGatewayBinding() {
    val received = mutableListOf<UInt>()
    val listener = object : ProbeListener {
        override fun ready(revision: UInt) {
            received.add(revision)
        }
    }
    GatewayProbe().use { probe ->
        probe.check(listener)
        probe.shutdown()
        probe.shutdown()
        try {
            probe.check(listener)
            error("closed probe accepted a callback")
        } catch (_: ProbeException.Closed) {
            check(received == listOf(1u))
        }
    }
}
