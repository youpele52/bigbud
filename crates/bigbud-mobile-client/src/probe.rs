//! Non-product binding smoke. Synchronous, no worker, no retained foreign callback.
use rustls_platform_verifier::BuilderVerifierExt;
use std::sync::{Arc, Mutex};

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum ProbeError {
    #[error("probe closed")]
    Closed,
    #[error("callback in progress or unavailable")]
    Busy,
    #[error("platform TLS configuration unavailable")]
    Tls,
}

#[uniffi::export(callback_interface)]
pub trait ProbeListener: Send + Sync {
    fn ready(&self, revision: u32);
}

#[derive(uniffi::Object)]
pub struct GatewayProbe {
    active: Mutex<bool>,
}

#[uniffi::export]
impl GatewayProbe {
    #[uniffi::constructor]
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            active: Mutex::new(true),
        })
    }

    /// A successful shutdown guarantees quiescence. Reentrant calls return Busy, never deadlock.
    pub fn shutdown(&self) -> Result<(), ProbeError> {
        *self.active.try_lock().map_err(|_| ProbeError::Busy)? = false;
        Ok(())
    }

    pub fn check(&self, listener: Box<dyn ProbeListener>) -> Result<(), ProbeError> {
        let active = self.active.try_lock().map_err(|_| ProbeError::Busy)?;
        if !*active {
            return Err(ProbeError::Closed);
        }
        let provider = rustls::crypto::aws_lc_rs::default_provider();
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .map_err(|_| ProbeError::Tls)?
            .with_platform_verifier()
            .map_err(|_| ProbeError::Tls)?
            .with_no_client_auth();
        // Construct the connector, not a network request. Certificate validation needs device tests.
        let _connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        listener.ready(crate::admission::HANDSHAKE_REVISION);
        Ok(())
    }
}
