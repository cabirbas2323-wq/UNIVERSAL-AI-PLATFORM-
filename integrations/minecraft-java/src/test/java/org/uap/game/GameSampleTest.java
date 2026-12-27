package org.uap.game;

import com.google.gson.JsonParser;
import org.bukkit.util.BoundingBox;
import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

class GameSampleTest {
    @Test
    void serializesNativeBoundingBoxAndPayloadFreeEvents() {
        var box = GameSample.fromBounds("opaque", "object", new BoundingBox(-2, 1, 3, 2, 3, 8));
        String line = GameSample.encode("room", "world", 2, Instant.parse("2026-12-27T00:00:00.000Z"),
            false, List.of(box), 1);
        String prefix = "UAP_MINECRAFT_JAVA_V1 ";
        assertTrue(line.startsWith(prefix));
        var json = JsonParser.parseString(line.substring(prefix.length())).getAsJsonObject();
        var entity = json.getAsJsonArray("entities").get(0).getAsJsonObject();
        assertEquals(-2, entity.get("x").getAsDouble());
        assertEquals(5, entity.get("depth").getAsDouble());
        var event = json.getAsJsonArray("events").get(0).getAsJsonObject();
        assertEquals("entity_moved", event.get("kind").getAsString());
        assertFalse(event.has("payload"));
        assertFalse(entity.has("uuid"));
    }

    @Test
    void rejectsUnsupportedAndOversizedInput() {
        assertThrows(IllegalArgumentException.class,
            () -> GameSample.fromBounds("has space", "object", new BoundingBox()));
        assertThrows(IllegalArgumentException.class,
            () -> GameSample.fromBounds("valid", "unexpected", new BoundingBox()));
        assertThrows(IllegalArgumentException.class,
            () -> GameSample.encode("room", "world", 1, Instant.EPOCH, true, List.of(), 129));
    }
}
