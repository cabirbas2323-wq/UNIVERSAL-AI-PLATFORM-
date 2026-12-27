local Publisher = require("./Publisher")
local root = {}
local reads = 0
local function part(shared, ancestor)
    local source = {
        shared = shared,
        Position = { X = 1, Y = 2, Z = 3 },
        Size = { X = 2, Y = 2, Z = 1 },
        IsA = function(_, kind) return kind == "BasePart" end,
        IsDescendantOf = function(_, target) return target == ancestor end,
    }
    source.CFrame = {
        PointToWorldSpace = function(_, corner)
            assert(source.shared and ancestor == root, "read unapproved bounds")
            reads += 1
            return { X = source.Position.X + corner.Z, Y = source.Position.Y + corner.Y,
                Z = source.Position.Z - corner.X }
        end,
    }
    return source
end
local approved = part(true, root)
local withheld = part(false, root)
local unrelated = part(true, {})
local sample = Publisher.new("fixture-room", "world", root, function(source)
    return source.shared
end, function(x, y, z)
    return { X = x, Y = y, Z = z }
end)
local entries = {
    { id = "allowed", role = "object", part = approved },
    { id = "withheld", role = "npc", part = withheld },
    { id = "out-of-root", role = "npc", part = unrelated },
}
local initial = sample(1, "2026-12-27T00:00:00.000Z", entries, false)
assert(initial.truncated and #initial.entities == 1 and reads == 8)
assert(initial.entities[1].x == 0.5 and #initial.events == 0 and initial.entities[1].depth == 2)
approved.Position.X = 7
local moved = sample(2, "2026-12-27T00:00:00.020Z", entries, false)
assert(moved.entities[1].x == 6.5 and moved.events[1].kind == "entity_moved")
approved.shared = false
local revoked = sample(3, "2026-12-27T00:00:00.040Z", entries, false)
assert(revoked.truncated and #revoked.entities == 0 and #revoked.events == 0)
assert(not pcall(sample, 3, "2026-12-27T00:00:00.050Z", entries, false))
print("PASS real Luau VM, simulated Studio parts: opt-in reads, root isolation, movement, revocation and replay")
