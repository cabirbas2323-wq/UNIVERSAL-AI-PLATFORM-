# Historical patch and checkpoint index

All source snapshots are preserved on the independent Dot/Sol Git branches. Reports are historical, not current feature claims. Raw runtime logs, credentials, private paths and original ZIP containers remain outside the public repository. Large patch files are split without byte changes; concatenate their numbered parts in order and compare SHA256. Do not apply the historical patches blindly.

| Package | Original patch | SHA256 | Archive path |
|---|---|---|---|
| UAP-1730-Checkpoint.zip | UAP-1730-from-noon.patch | `f5046aacd7d58ee7aa22f83b067c86dc98bcbdf652bf041729536225f70a0877` | `patches/UAP-1730-Checkpoint/UAP-1730-from-noon.patch.part*` |
| UAP-1730-Checkpoint.zip | UAP-1730-from-PR11.patch | `be54711a20e3e1e376faaeffcc08d2e313b3d849f1fa5eb0c698a25ab8807aab` | `patches/UAP-1730-Checkpoint/UAP-1730-from-PR11.patch.part*` |
| UAP-24h-checkpoint.zip | UAP-24h-checkpoint.patch | `6372c551d60cac4007be3e19833501c7a2685e98e322eba204d17583688f9bf7` | `pre-reset/UAP-24h-checkpoint.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | UAP-Dec27-Noon-from-Midnight.patch | `8468f3d984251ef7f190b00d1a67bce5aa89f73dc38143bbb82e124bc00702ca` | `patches/UAP-Dec27-Noon-Checkpoint/UAP-Dec27-Noon-from-Midnight.patch.part*` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-1730-from-PR11.patch | `be54711a20e3e1e376faaeffcc08d2e313b3d849f1fa5eb0c698a25ab8807aab` | `patches/UAP-1730-Checkpoint/UAP-1730-from-PR11.patch.part*` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-1730-from-noon.patch | `f5046aacd7d58ee7aa22f83b067c86dc98bcbdf652bf041729536225f70a0877` | `patches/UAP-1730-Checkpoint/UAP-1730-from-noon.patch.part*` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-cumulative-from-1730.patch | `507a257c957faac54ab4fc81b09c921a3123434cb444bc8581410a64a872ea25` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cumulative-from-1730.patch.part*` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-cycle2.patch | `d74e846fae12ea2228763bbe92d0e2dbc7aca0026933a03d3465747828fd991c` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle2.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-cycle3.patch | `47f1a69c4ebbac5153c14db732b45a022230c59c7fa68cdb762dc35b5244a768` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle3.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-cycle4.patch | `c529983c439fe390594724d5a72e891ecd0d34293577487b190bfdeae0c1f456` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle4.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-cycle5.patch | `dd0c7c016741c31c66a1fa13a9fb01591a0df121fc3da1c1ed907fbf0fe6102a` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle5.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | prior-midnight/UAP-Midnight-from-1730.patch | `fa771aa1b58e49707cac13109a3d1dfc0152a0996ec173e859affd4c7e1fb84a` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-from-1730.patch` |
| UAP-Dec27-Noon-Checkpoint.zip | verification/dec27-codex-rtc/source.patch | `5d062fe12c271d1d429ec3a12a4c248ba313bbf7e247b4489f87cc57709edd0b` | `rtc/UAP-RTC-evidence.patch` |
| UAP-Midnight-Checkpoint.zip | UAP-1730-from-PR11.patch | `be54711a20e3e1e376faaeffcc08d2e313b3d849f1fa5eb0c698a25ab8807aab` | `patches/UAP-1730-Checkpoint/UAP-1730-from-PR11.patch.part*` |
| UAP-Midnight-Checkpoint.zip | UAP-1730-from-noon.patch | `f5046aacd7d58ee7aa22f83b067c86dc98bcbdf652bf041729536225f70a0877` | `patches/UAP-1730-Checkpoint/UAP-1730-from-noon.patch.part*` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-cumulative-from-1730.patch | `507a257c957faac54ab4fc81b09c921a3123434cb444bc8581410a64a872ea25` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cumulative-from-1730.patch.part*` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-cycle2.patch | `d74e846fae12ea2228763bbe92d0e2dbc7aca0026933a03d3465747828fd991c` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle2.patch` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-cycle3.patch | `47f1a69c4ebbac5153c14db732b45a022230c59c7fa68cdb762dc35b5244a768` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle3.patch` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-cycle4.patch | `c529983c439fe390594724d5a72e891ecd0d34293577487b190bfdeae0c1f456` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle4.patch` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-cycle5.patch | `dd0c7c016741c31c66a1fa13a9fb01591a0df121fc3da1c1ed907fbf0fe6102a` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-cycle5.patch` |
| UAP-Midnight-Checkpoint.zip | UAP-Midnight-from-1730.patch | `fa771aa1b58e49707cac13109a3d1dfc0152a0996ec173e859affd4c7e1fb84a` | `patches/UAP-Dec27-Noon-Checkpoint/prior-midnight/UAP-Midnight-from-1730.patch` |
| UAP-Noon-Checkpoint.zip | UAP-Noon.patch | `007ca3f6912273b541b2b7f3c1e9f114d4ecd6e156772b282a8f065fd35c11ee` | `patches/UAP-Noon-Checkpoint/UAP-Noon.patch.part*` |
| UAP-RTC-Evidence.zip | evidence/source.patch | `5d062fe12c271d1d429ec3a12a4c248ba313bbf7e247b4489f87cc57709edd0b` | `rtc/UAP-RTC-evidence.patch` |
| UAP-Sol-Game-Environment-Goal.zip | UAP-Sol-Game-Environment-from-Bedrock.patch | `0c4a944baa52f71ed05224aee02abd4ea5d0425a8f325bbbbb920952454ac991` | `patches/UAP-Sol-Game-Environment-Goal/UAP-Sol-Game-Environment-from-Bedrock.patch.part*` |
| UAP-Sol-Game-Environment-Goal.zip | UAP-Sol-Game-Environment.patch | `2f3d8a2d2505575f57cfde07bde15ff75aefabeeb55742011e583a185c014a46` | `patches/UAP-Sol-Game-Environment-Goal/UAP-Sol-Game-Environment.patch.part*` |
| UAP-Sol-Game-Environment-Goal.zip | checkpoints/02-engine-fixtures/CHANGE.patch | `88ffc1310651f6e0a95f9ed6c0bb7dc14eb8b45b336bd6400e225d37b7f07136` | `patches/UAP-Sol-Game-Environment-Goal/checkpoints/02-engine-fixtures/CHANGE.patch` |
| UAP-Sol-Game-Environment-Goal.zip | checkpoints/01-local-stream/CHANGE.patch | `c87298d88feeb0e38408452a8220a203b5daf7fabee5ccea1c6d20c1f52aee38` | `patches/UAP-Sol-Game-Environment-Goal/checkpoints/01-local-stream/CHANGE.patch` |
| UAP-Sol-GameAdapters.zip | UAP-Sol-GameAdapters.patch | `42e708a6b538d4d7f4142acfb63564c9ec2bbc3584cdf7e021900483e84d8eab` | `sol/UAP-Sol-GameAdapters.patch` |
| UAP-Dec27-2000-Checkpoint.zip | UAP-Dec27-2000-from-Noon.patch | `ef9d4b38f20d10ea751cb21fc162d13d695f77e038b531c228cfece8832eac1b` | `patches/UAP-Dec27-2000-Checkpoint/UAP-Dec27-2000-from-Noon.patch.part*` |
