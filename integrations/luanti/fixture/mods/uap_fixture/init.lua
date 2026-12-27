local publisher = dofile(core.get_modpath("uap_fixture") .. "/publisher.lua")
local permitted
local sample = publisher.new(core, "luanti-demo", "fixture-world", function(object)
    return object == permitted
end)

core.register_entity("uap_fixture:object", {
    initial_properties = {
        physical = false,
        pointable = false,
        visual = "cube",
        collisionbox = { -0.5, -1, -0.25, 0.5, 1, 0.75 },
        static_save = false,
    }
})

core.after(0, function()
    permitted = assert(core.add_entity({ x = 2, y = 4, z = 6 }, "uap_fixture:object"))
    local hidden = assert(core.add_entity({ x = 0, y = 2, z = 0 }, "uap_fixture:object"))
    local entries = {
        { id = "fixture-object", role = "object", object = permitted },
        { id = "fixture-private", role = "npc", object = hidden },
    }
    print(sample(1, entries, false))
    core.after(1.15, function()
        permitted:move_to({ x = 2, y = 4, z = 9 }, false)
        print(sample(2, entries, false))
        core.after(1.15, function()
            permitted:remove()
            print(sample(3, entries, false))
            core.request_shutdown("Fixture complete", false, 0)
        end)
    end)
end)
