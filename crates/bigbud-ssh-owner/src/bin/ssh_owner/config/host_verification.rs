use super::{ErrorCode, UNSUPPORTED};

/// U23: host-key algorithms a plain pinned key may use (OpenSSH defaults
/// minus SHA-1 `ssh-rsa` and DSA).
const KEY_ALGORITHMS: [&str; 6] = [
    "ssh-ed25519",
    "ecdsa-sha2-nistp256",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp521",
    "rsa-sha2-512",
    "rsa-sha2-256",
];

/// Host-certificate algorithms accepted under `@cert-authority` trust: every
/// key type above as an OpenSSH `-cert-v01` certificate (no DSA, no SHA-1).
const CERTIFICATE_ALGORITHMS: [&str; 6] = [
    "ssh-ed25519-cert-v01@openssh.com",
    "ecdsa-sha2-nistp256-cert-v01@openssh.com",
    "ecdsa-sha2-nistp384-cert-v01@openssh.com",
    "ecdsa-sha2-nistp521-cert-v01@openssh.com",
    "rsa-sha2-512-cert-v01@openssh.com",
    "rsa-sha2-256-cert-v01@openssh.com",
];

/// CA signature algorithms the handshake may verify a host certificate with;
/// RSA CAs sign with SHA-2 only (`ssh-rsa` SHA-1 is refused).
pub(crate) const CA_SIGNATURE_ALGORITHMS: &str = "CASignatureAlgorithms=ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256";

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(crate) enum HostVerification {
    /// A plain pinned host key of any accepted type (U23). The launch passes
    /// exactly the pinned types; the name predates multi-type pins.
    #[default]
    Ed25519Key,
    /// A host certificate signed by an exact-alias `@cert-authority` key of
    /// any accepted type (ed25519, ECDSA, RSA); the name predates multi-type CAs.
    Ed25519Certificate,
}

impl HostVerification {
    pub(super) fn parse(value: &str) -> Result<Self, ErrorCode> {
        let certificates = !value.is_empty()
            && value
                .split(',')
                .all(|algorithm| CERTIFICATE_ALGORITHMS.contains(&algorithm));
        if certificates {
            return Ok(Self::Ed25519Certificate);
        }
        // A user list drawn only from the accepted algorithms selects key
        // pinning; no modifier, SHA-1 `ssh-rsa`, DSA or other certificate.
        let plain = !value.is_empty()
            && value
                .split(',')
                .all(|algorithm| KEY_ALGORITHMS.contains(&algorithm));
        if plain {
            Ok(Self::Ed25519Key)
        } else {
            Err(UNSUPPORTED)
        }
    }

    pub(crate) const fn option(self) -> &'static str {
        match self {
            Self::Ed25519Key => "HostKeyAlgorithms=ssh-ed25519",
            Self::Ed25519Certificate => concat!(
                "HostKeyAlgorithms=ssh-ed25519-cert-v01@openssh.com,",
                "ecdsa-sha2-nistp256-cert-v01@openssh.com,",
                "ecdsa-sha2-nistp384-cert-v01@openssh.com,",
                "ecdsa-sha2-nistp521-cert-v01@openssh.com,",
                "rsa-sha2-512-cert-v01@openssh.com,",
                "rsa-sha2-256-cert-v01@openssh.com"
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{CA_SIGNATURE_ALGORITHMS, HostVerification};

    #[test]
    fn certificate_lists_admit_ecdsa_and_sha2_rsa_but_never_sha1_or_dsa() {
        for value in [
            "ecdsa-sha2-nistp256-cert-v01@openssh.com",
            "ecdsa-sha2-nistp521-cert-v01@openssh.com,rsa-sha2-512-cert-v01@openssh.com",
            "rsa-sha2-256-cert-v01@openssh.com",
        ] {
            assert_eq!(
                HostVerification::parse(value),
                Ok(HostVerification::Ed25519Certificate)
            );
        }
        for value in [
            "ssh-rsa-cert-v01@openssh.com",
            "ssh-dss-cert-v01@openssh.com",
            "ssh-ed25519-cert-v01@openssh.com,ssh-ed25519",
        ] {
            assert!(HostVerification::parse(value).is_err());
        }
        let option = HostVerification::Ed25519Certificate.option();
        assert!(option.contains("ecdsa-sha2-nistp384-cert-v01@openssh.com"));
        assert!(!option.contains("ssh-rsa-cert"));
        assert!(!CA_SIGNATURE_ALGORITHMS.contains("ssh-rsa"));
    }
}
