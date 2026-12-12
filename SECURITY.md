# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security vulnerability. Report it privately through GitHub Security Advisories when the repository is published, or contact the maintainers through the security contact listed in the repository profile.

Include:

- affected version/commit;
- whether the issue requires local administrator access;
- reproduction steps or a proof of concept;
- whether driver installation, rollback, deletion, or download execution is involved;
- suggested mitigation if known.

## Scope and threat model

DriverTrove is a local Windows utility. High-risk areas include:

- command injection through device IDs, file paths, or provider metadata;
- malicious or spoofed driver metadata/downloads;
- installer execution or package confusion;
- unsafe forced driver operations;
- privilege escalation assumptions;
- renderer-to-main IPC abuse;
- insecure plaintext or non-vendor download URLs.

The app is designed so that renderer content has no Node integration, network download targets are HTTPS and vendor-domain allowlisted, catalog hashes are verified when available, and downloaded packages are never executed automatically.

## Supported versions

Until the first stable release, only the latest commit on the default branch is supported.
