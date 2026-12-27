package org.uap.game;

import com.google.gson.Gson;
import org.bukkit.util.BoundingBox;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

final class GameSample {
    static final int MAX_ENTITIES = 512;
    static final int MAX_EVENTS = 128;
    private static final int MAX_LINE_BYTES = 256 * 1024;
    private static final Pattern ID = Pattern.compile("[A-Za-z0-9:_-]{1,120}");
    private static final Set<String> ROLES = Set.of("player", "npc", "obstacle", "object", "zone");
    private static final DateTimeFormatter UTC_MILLIS = new DateTimeFormatterBuilder().appendInstant(3).toFormatter();
    private static final Gson JSON = new Gson();

    record EntityBox(String id, String role, double x, double y, double z, double width, double height, double depth) { }
    private record Event(String id, String kind, long tick, String occurredAt) { }
    private record Frame(int schemaVersion, String basis, String environmentId, String instanceId, long tick,
                         String capturedAt, boolean paused, boolean truncated, List<EntityBox> entities, List<Event> events) { }

    static String id(String value) {
        if (value == null || !ID.matcher(value).matches()) throw new IllegalArgumentException("Invalid opaque game ID");
        return value;
    }

    static String role(String value) {
        if (value == null || !ROLES.contains(value)) throw new IllegalArgumentException("Unsupported game role");
        return value;
    }

    static EntityBox fromBounds(String id, String role, BoundingBox bounds) {
        return new EntityBox(id(id), role(role),
            coordinate(bounds.getMinX()), coordinate(bounds.getMinY()), coordinate(bounds.getMinZ()),
            coordinate(bounds.getWidthX()), coordinate(bounds.getHeight()), coordinate(bounds.getWidthZ()));
    }

    static String encode(String environment, String instance, long tick, Instant captured, boolean truncated,
                         List<EntityBox> entities, int movementCount) {
        if (tick < 0 || entities.size() > MAX_ENTITIES || movementCount < 0 || movementCount > MAX_EVENTS) {
            throw new IllegalArgumentException("Invalid Java game sample bounds");
        }
        String time = UTC_MILLIS.format(captured);
        List<Event> events = java.util.stream.IntStream.range(0, movementCount)
            .mapToObj(index -> new Event("move-" + tick + "-" + index, "entity_moved", tick, time)).toList();
        String line = "UAP_MINECRAFT_JAVA_V1 " + JSON.toJson(new Frame(2, "right_handed_y_up",
            id(environment), id(instance), tick, time, false, truncated, entities, events));
        if (line.getBytes(StandardCharsets.UTF_8).length > MAX_LINE_BYTES) {
            throw new IllegalArgumentException("Java game sample too large");
        }
        return line;
    }

    private static double coordinate(double value) {
        if (!Double.isFinite(value) || Math.abs(value) > 1e9) throw new IllegalArgumentException("Invalid world coordinate");
        return value;
    }
}
