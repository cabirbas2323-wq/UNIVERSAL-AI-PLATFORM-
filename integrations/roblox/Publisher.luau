-- Server ModuleScript. Call from a trusted game script with explicitly shared parts.
local Publisher = {}

local ROLES = { player = true, npc = true, object = true, obstacle = true, zone = true }
local function isId(value)
    return type(value) == "string" and #value <= 120 and value:match("^[A-Za-z0-9:_%-]+$") ~= nil
end

local function finite(value)
    return type(value) == "number" and value == value and math.abs(value) <= 1e9
end

local function bounds(part, makeVector)
    local transform, size = part.CFrame, part.Size
    local minX, minY, minZ = math.huge, math.huge, math.huge
    local maxX, maxY, maxZ = -math.huge, -math.huge, -math.huge
    for _, x in ipairs({ -0.5, 0.5 }) do
        for _, y in ipairs({ -0.5, 0.5 }) do
            for _, z in ipairs({ -0.5, 0.5 }) do
                local corner = transform:PointToWorldSpace(makeVector(size.X * x, size.Y * y, size.Z * z))
                -- Roblox world forward is -Z; +X right and +Y up, already right-handed.
                if not finite(corner.X) or not finite(corner.Y) or not finite(corner.Z) then return nil end
                minX, maxX = math.min(minX, corner.X), math.max(maxX, corner.X)
                minY, maxY = math.min(minY, corner.Y), math.max(maxY, corner.Y)
                minZ, maxZ = math.min(minZ, corner.Z), math.max(maxZ, corner.Z)
            end
        end
    end
    local width, height, depth = maxX - minX, maxY - minY, maxZ - minZ
    if not finite(width) or not finite(height) or not finite(depth) then return nil end
    return { x = minX, y = minY, z = minZ, width = width, height = height, depth = depth }
end

function Publisher.new(environmentId, instanceId, root, canShare, makeVector)
    assert(isId(environmentId) and isId(instanceId) and root and type(canShare) == "function")
    makeVector = makeVector or Vector3.new
    local previous, lastTick, lastTimestamp = {}, -1, ""
    return function(tick, timestamp, entries, paused)
        assert(type(tick) == "number" and tick % 1 == 0 and tick > lastTick and tick <= 9007199254740991)
        assert(type(timestamp) == "string" and #timestamp == 24 and timestamp > lastTimestamp)
        assert(type(entries) == "table" and type(paused) == "boolean")
        local seen, current, entities, events = {}, {}, {}, {}
        local truncated = #entries > 512
        for i = 1, math.min(#entries, 512) do
            local entry = entries[i]
            assert(isId(entry.id) and ROLES[entry.role] and not seen[entry.id])
            seen[entry.id] = true
            local part = entry.part
            local geometry
            if part and part:IsA("BasePart") and part:IsDescendantOf(root) and canShare(part) == true then
                geometry = bounds(part, makeVector)
            end
            if geometry then
                local center = part.Position
                local prior = previous[entry.id]
                current[entry.id] = { part = part, x = center.X, y = center.Y, z = center.Z }
                entities[#entities + 1] = {
                    id = entry.id, role = entry.role, x = geometry.x, y = geometry.y, z = geometry.z,
                    width = geometry.width, height = geometry.height, depth = geometry.depth,
                }
                if prior and prior.part == part and (prior.x ~= center.X or prior.y ~= center.Y or prior.z ~= center.Z) then
                    if #events < 128 then
                        events[#events + 1] = {
                            id = "move-" .. tick .. "-" .. #events, kind = "entity_moved", tick = tick, occurredAt = timestamp,
                        }
                    else
                        truncated = true
                    end
                end
            else
                truncated = true
            end
        end
        previous, lastTick, lastTimestamp = current, tick, timestamp
        return {
            schemaVersion = 2, basis = "right_handed_y_up", environmentId = environmentId, instanceId = instanceId,
            tick = tick, capturedAt = timestamp, paused = paused, truncated = truncated, entities = entities, events = events,
        }
    end
end

return Publisher
