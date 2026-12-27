package org.uap.game;

import org.bukkit.util.BoundingBox;
import java.time.Instant;
import java.util.List;

/** Emits deterministic test data using the shipped Java codec and Paper API BoundingBox. */
public final class FixtureExport {
    public static void main(String[] args) {
        var time = Instant.parse("2026-12-27T00:00:00.000Z");
        for (int tick = 1; tick <= 2; tick++) {
            int x = tick * 2;
            var entity = GameSample.fromBounds("fixture-box", "object", new BoundingBox(x, 1, 3, x + 1, 3, 8));
            System.out.println(GameSample.encode("fixture-room", "fixture-world", tick,
                time.plusMillis(20L * tick), false, List.of(entity), tick - 1));
        }
    }
}
