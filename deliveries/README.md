# UAP verified deliveries

28 Dec 2026 10:00 TRT: 347 tests on Node 22 and 24. Full project source, patch, test evidence and blockers. Public copy: one local test filesystem path redacted; source files and all other archive entries are byte-identical.

Public ZIP SHA-256: `ebc5383871cbcb82db3d796236c0296558f80db909a3e6df4487dfdc8fcde1db`.

28 Dec 2026 14:17 TRT intermediate checkpoint: 453 tests on Linux Node 22/24; both Windows jobs 452 passed, one existing POSIX skip, native synthetic ACP shim succeeded. Real local Chromium/workerd TLS TURN relay evidence; not WAN, external account or deployment.

- Source commit: `668b8e52d8df42808d135a88dcf62a802ca06afa`.
- Public ZIP: `UAP-Dec28-1417-Checkpoint.zip` (1846979 bytes), SHA-256 `6f7f99865c25e6298e13127ef3a027cb5f2dde8160ea9926c57d2d1ef2950fd5`.
- Source and cumulative patch byte-identical; private local metadata in outer notes/logs redacted.

28 Dec 2026 15:48 TRT verified intermediate checkpoint: 479/479 local Linux tests on Node 22.13/24.24, four successful hosted Linux/Windows CI jobs (Windows 478 passing, one existing POSIX-only skip), clean package/source reconstruction, 50 mock ACP processes, actual local Chromium/workerd/TLS TURN and synthetic native Windows UIA. No production deployment or real account verification.

- Source commit: `d8024d2131ea399bc5cc786b7ab6b24ffdfd6b37`.
- Public ZIP: `UAP-Dec28-1548-Checkpoint.zip` (2632422 bytes), SHA-256 `e418c4b4f788222271b65a11d03bc0b85d75ab6ee3834482f8be18c295c84a79`.
- Source and cumulative patch byte-identical; private local metadata in outer notes/logs redacted.
