package org.uap.game;

import java.util.Optional;

/** Trusted, cooperating server plugin API. Invoke during a server tick on the primary thread. */
public interface SnapshotSource {
    /** One V2 line or empty if no fresh sample is available. No file or network I/O. */
    Optional<String> sample();
}
