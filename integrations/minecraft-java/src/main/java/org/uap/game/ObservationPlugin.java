package org.uap.game;

import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Entity;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

public final class ObservationPlugin extends JavaPlugin {
    private record Entry(String alias, UUID entity, String role) { }
    private record Position(double x, double y, double z) { }
    private record Scope(String environment, String instance, UUID world, List<Entry> entries) { }

    @Override
    public void onEnable() {
        saveDefaultConfig();
        if (!getConfig().getBoolean("enabled")) return;
        try {
            Scope scope = readScope();
            var source = new ApprovedSource(scope);
            Bukkit.getServicesManager().register(SnapshotSource.class, source, this, ServicePriority.Normal);
        } catch (IllegalArgumentException failure) {
            getLogger().warning("Invalid UAP observation configuration. Sampling is disabled.");
        }
    }

    @Override
    public void onDisable() {
        Bukkit.getServicesManager().unregisterAll(this);
    }

    private Scope readScope() {
        String environment = GameSample.id(getConfig().getString("environment"));
        String instance = GameSample.id(getConfig().getString("instance"));
        UUID world = UUID.fromString(getConfig().getString("world-uuid", ""));
        ConfigurationSection configured = getConfig().getConfigurationSection("entities");
        if (configured == null || configured.getKeys(false).size() > GameSample.MAX_ENTITIES) {
            throw new IllegalArgumentException("Invalid configured entity count");
        }
        var entries = new ArrayList<Entry>();
        var seen = new HashSet<UUID>();
        for (String alias : configured.getKeys(false)) {
            UUID entity = UUID.fromString(configured.getString(alias + ".uuid", ""));
            if (!seen.add(entity)) throw new IllegalArgumentException("Duplicate entity mapping");
            entries.add(new Entry(GameSample.id(alias), entity, GameSample.role(configured.getString(alias + ".role"))));
        }
        return new Scope(environment, instance, world, List.copyOf(entries));
    }

    private final class ApprovedSource implements SnapshotSource {
        private final Scope scope;
        private Map<String, Position> previous = Map.of();
        private World observedWorld;
        private int lastTick = -1;
        private Instant lastTime = Instant.EPOCH;

        ApprovedSource(Scope scope) { this.scope = scope; }

        @Override
        public Optional<String> sample() {
            if (!Bukkit.isPrimaryThread()) throw new IllegalStateException("Observation requires the primary server thread");
            if (!isEnabled() || !getConfig().getBoolean("enabled")) return Optional.empty();
            World world = Bukkit.getWorld(scope.world());
            int tick = Bukkit.getCurrentTick();
            Instant time = Instant.ofEpochMilli(System.currentTimeMillis());
            if (world == null || (observedWorld != null && observedWorld != world) ||
                tick <= lastTick || !time.isAfter(lastTime) ||
                !scope.world().toString().equalsIgnoreCase(getConfig().getString("world-uuid", "")) ||
                !scope.environment().equals(getConfig().getString("environment")) ||
                !scope.instance().equals(getConfig().getString("instance"))) return Optional.empty();

            var boxes = new ArrayList<GameSample.EntityBox>();
            var current = new HashMap<String, Position>();
            int moves = 0;
            boolean incomplete = false;
            for (Entry entry : scope.entries()) {
                String key = "entities." + entry.alias();
                if (!entry.entity().toString().equalsIgnoreCase(getConfig().getString(key + ".uuid", "")) ||
                    !entry.role().equals(getConfig().getString(key + ".role"))) {
                    incomplete = true;
                    continue;
                }
                Entity entity = Bukkit.getEntity(entry.entity());
                if (entity == null || !entity.isValid() || entity.getWorld() != world) {
                    incomplete = true;
                    continue;
                }
                try {
                    boxes.add(GameSample.fromBounds(entry.alias(), entry.role(), entity.getBoundingBox()));
                } catch (IllegalArgumentException invalid) {
                    incomplete = true;
                    continue;
                }
                var location = entity.getLocation();
                var position = new Position(location.getX(), location.getY(), location.getZ());
                current.put(entry.alias(), position);
                Position prior = previous.get(entry.alias());
                if (prior != null && !prior.equals(position)) moves++;
            }
            incomplete |= moves > GameSample.MAX_EVENTS;
            String frame = GameSample.encode(scope.environment(), scope.instance(), tick, time, incomplete,
                boxes, Math.min(moves, GameSample.MAX_EVENTS));
            observedWorld = world;
            previous = current;
            lastTick = tick;
            lastTime = time;
            return Optional.of(frame);
        }
    }
}
