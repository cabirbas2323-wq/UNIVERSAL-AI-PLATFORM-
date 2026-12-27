-- Opt-in server-side Luanti publisher. Holds no filesystem or network capability.
local M = {}

local roles = { player = true, npc = true, object = true, obstacle = true, zone = true }
local function valid_id(value)
    return type(value) == "string" and #value <= 120 and value:match("^[A-Za-z0-9:_%-]+$") ~= nil
end

local function bounded(value)
    return type(value) == "number" and value == value and math.abs(value) <= 1e9
end

local function geometry(object)
    local position = object:get_pos()
    local properties = object:get_properties()
    local box = properties and properties.collisionbox
    if not position or type(box) ~= "table" then return nil end
    if not bounded(position.x) or not bounded(position.y) or not bounded(position.z) then return nil end
    for i = 1, 6 do
        if not bounded(box[i]) then return nil end
    end
    if box[1] > box[4] or box[2] > box[5] or box[3] > box[6] then return nil end
    -- Luanti is left-handed. Reflect Z and use the reflected minimum corner.
    local x, y, z = position.x + box[1], position.y + box[2], -(position.z + box[6])
    local width, height, depth = box[4] - box[1], box[5] - box[2], box[6] - box[3]
    if not (bounded(x) and bounded(y) and bounded(z) and bounded(width) and bounded(height) and bounded(depth)) then
        return nil
    end
    return { x = x, y = y, z = z, width = width, height = height, depth = depth }
end

function M.new(api, environment_id, instance_id, can_share, utc_now)
    assert(valid_id(environment_id) and valid_id(instance_id) and type(can_share) == "function")
    utc_now = utc_now or function() return os.date("!%Y-%m-%dT%H:%M:%S.000Z", os.time()) end
    local previous = {}
    local last_tick = -1
    local last_timestamp = ""

    return function(tick, entries, paused)
        assert(type(tick) == "number" and tick % 1 == 0 and tick > last_tick and tick <= 9007199254740991)
        assert(type(entries) == "table" and type(paused) == "boolean")
        local timestamp = utc_now()
        assert(type(timestamp) == "string" and timestamp > last_timestamp)
        local entities, events, current, seen = {}, {}, {}, {}
        local truncated = #entries > 512
        for i = 1, math.min(512, #entries) do
            local entry = entries[i]
            assert(valid_id(entry.id) and roles[entry.role] and not seen[entry.id] and entry.object)
            seen[entry.id] = true
            local box
            if can_share(entry.object) == true then box = geometry(entry.object) end
            if box then
                box.id, box.role = entry.id, entry.role
                entities[#entities + 1] = box
                current[entry.id] = { object = entry.object, box = box }
                local prior = previous[entry.id]
                if prior and prior.object == entry.object and
                    (box.x ~= prior.box.x or box.y ~= prior.box.y or box.z ~= prior.box.z) then
                    if #events < 128 then
                        events[#events + 1] = { kind = "entity_moved", tick = tick,
                            occurredAt = timestamp, id = "move-" .. tick .. "-" .. #events }
                    else
                        truncated = true
                    end
                end
            else
                truncated = true
            end
        end
        -- Some supported Luanti JSON writers encode an empty Lua table as null.
        -- Keep the V2 array contract without interpreting or changing object payloads.
        local entity_json = #entities > 0 and api.write_json(entities) or "[]"
        local event_json = #events > 0 and api.write_json(events) or "[]"
        local payload = assert(api.write_json({
            schemaVersion = 2, basis = "right_handed_y_up", environmentId = environment_id,
            instanceId = instance_id, tick = tick, capturedAt = timestamp,
            paused = paused, truncated = truncated,
        }))
        local result = payload:sub(1, -2) .. ',"entities":' .. assert(entity_json) .. ',"events":' .. assert(event_json) .. '}'
        assert(#result <= 256 * 1024)
        previous, last_tick, last_timestamp = current, tick, timestamp
        return "UAP_LUANTI_V1 " .. result
    end
end

return M
