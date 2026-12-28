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

28 Dec 2026 18:00 TRT delivery (verified release candidate, 16:25 TRT): 281 tracked source files, 488/488 Linux Node22.13/24.24 tests, four successful GitHub Actions jobs (Windows 487 passing plus one existing POSIX-only skip), frozen clean ZIP reconstruction, 50 simultaneous mock ACP processes with zero tracked orphans per runtime, actual local Chromium/CDP/Workerd/TLS TURN/Godot/Luanti and synthetic native Windows UIA evidence. Includes Turkish delivery report, benchmark/raw verification records and known limitations. No production deployment, main change or real external account verification.

- Source commit: `42fcb25e019fb34ed271e100b322e8fd89dd7678`.
- Public ZIP: `UAP-Dec28-1800-Checkpoint.zip` (3045469 bytes), SHA-256 `e67613110f050c5d699cf573e5cc68c134efb11291a38197d46bd9ce96a33bec`.
- Source and cumulative patch byte-identical; private local metadata in outer notes/logs redacted.
