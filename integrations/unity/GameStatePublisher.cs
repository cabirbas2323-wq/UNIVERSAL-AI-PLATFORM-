using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using UnityEngine;

namespace Uap.Game
{
    /// <summary>Call on the Unity main thread with only explicitly selected Collider references.</summary>
    public sealed class GameStatePublisher
    {
        private static readonly Regex OpaqueId = new Regex(@"\A[A-Za-z0-9:_-]{1,120}\z", RegexOptions.CultureInvariant);
        private const int MaximumEntities = 512;
        private const int MaximumEvents = 128;
        private const int MaximumLineBytes = 256 * 1024;
        private const string Prefix = "UAP_UNITY_V1 ";
        private readonly string environmentId;
        private readonly string instanceId;
        private readonly Transform root;
        private readonly Func<Collider, bool> canShare;
        private readonly Func<DateTimeOffset> utcNow;
        private Dictionary<string, Sampled> previous = new Dictionary<string, Sampled>();
        private long lastTick = -1;
        private long lastTimestamp = long.MinValue;

        public sealed class Entry
        {
            public readonly string Id;
            public readonly string Role;
            public readonly Collider Collider;

            public Entry(string id, string role, Collider collider)
            {
                Id = id;
                Role = role;
                Collider = collider;
            }
        }

        private sealed class Sampled
        {
            public Collider Collider;
            public Vector3 Position;
        }

        [Serializable]
        private sealed class EntityBox
        {
            public string id;
            public string role;
            public float x, y, z, width, height, depth;
        }

        [Serializable]
        private sealed class GameEvent
        {
            public string id;
            public string kind;
            public long tick;
            public string occurredAt;
        }

        [Serializable]
        private sealed class Frame
        {
            public int schemaVersion = 2;
            public string basis = "right_handed_y_up";
            public string environmentId;
            public string instanceId;
            public long tick;
            public string capturedAt;
            public bool paused, truncated;
            public EntityBox[] entities;
            public GameEvent[] events;
        }

        public GameStatePublisher(string environmentId, string instanceId, Transform root,
            Func<Collider, bool> canShare, Func<DateTimeOffset> utcNow = null)
        {
            this.environmentId = ValidateId(environmentId);
            this.instanceId = ValidateId(instanceId);
            this.root = root ? root : throw new ArgumentException("Missing shared Unity root.", nameof(root));
            this.canShare = canShare ?? throw new ArgumentNullException(nameof(canShare));
            this.utcNow = utcNow ?? (() => DateTimeOffset.UtcNow);
        }

        public string Capture(long tick, bool paused, IReadOnlyList<Entry> entries)
        {
            if (entries == null) throw new ArgumentNullException(nameof(entries));
            var time = utcNow().ToUniversalTime();
            var stamp = time.ToUnixTimeMilliseconds();
            if (tick <= lastTick || tick > 9007199254740991L || stamp <= lastTimestamp)
                throw new ArgumentException("Unity sample tick or UTC clock did not advance.");

            var captured = time.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
            var boxes = new List<EntityBox>();
            var events = new List<GameEvent>();
            var current = new Dictionary<string, Sampled>();
            var seen = new HashSet<string>();
            var seenColliders = new HashSet<Collider>();
            var truncated = entries.Count > MaximumEntities;
            for (var index = 0; index < Math.Min(entries.Count, MaximumEntities); index++)
            {
                var entry = entries[index] ?? throw new ArgumentException("Null Unity entry.");
                var collider = entry.Collider;
                if (!seen.Add(ValidateId(entry.Id)) || !ValidRole(entry.Role) || (collider && !seenColliders.Add(collider)))
                    throw new ArgumentException("Duplicate Unity entry or invalid role.");
                if (!root || !collider || !collider.transform.IsChildOf(root) || !canShare(collider) ||
                    !collider.enabled || !collider.gameObject.activeInHierarchy)
                {
                    truncated = true;
                    continue;
                }
                var box = collider.bounds;
                var minimum = box.min;
                var size = box.size;
                var z = -box.max.z;
                var position = collider.transform.position;
                if (!Bounded(minimum.x) || !Bounded(minimum.y) || !Bounded(z) ||
                    !Extent(size.x) || !Extent(size.y) || !Extent(size.z) ||
                    !Bounded(position.x) || !Bounded(position.y) || !Bounded(position.z))
                {
                    truncated = true;
                    continue;
                }
                boxes.Add(new EntityBox
                {
                    id = entry.Id, role = entry.Role,
                    x = minimum.x, y = minimum.y, z = z, width = size.x, height = size.y, depth = size.z
                });
                current.Add(entry.Id, new Sampled { Collider = collider, Position = position });
                if (previous.TryGetValue(entry.Id, out var prior) && prior.Collider == collider &&
                    !prior.Position.Equals(position))
                {
                    if (events.Count < MaximumEvents)
                        events.Add(new GameEvent { id = "move-" + tick + "-" + events.Count,
                            kind = "entity_moved", tick = tick, occurredAt = captured });
                    else
                        truncated = true;
                }
            }
            var frame = new Frame
            {
                environmentId = environmentId, instanceId = instanceId, tick = tick, capturedAt = captured,
                paused = paused, truncated = truncated, entities = boxes.ToArray(), events = events.ToArray()
            };
            var line = Prefix + JsonUtility.ToJson(frame);
            if (Encoding.UTF8.GetByteCount(line) > MaximumLineBytes)
                throw new InvalidOperationException("Unity observation exceeds the local frame limit.");
            previous = current;
            lastTick = tick;
            lastTimestamp = stamp;
            return line;
        }

        private static string ValidateId(string value)
        {
            if (value == null || !OpaqueId.IsMatch(value)) throw new ArgumentException("Invalid opaque game identifier.");
            return value;
        }

        private static bool ValidRole(string role) =>
            role == "player" || role == "npc" || role == "object" || role == "obstacle" || role == "zone";
        private static bool Bounded(float value) => value >= -1e9f && value <= 1e9f;
        private static bool Extent(float value) => value >= 0 && value <= 1e9f;
    }
}
