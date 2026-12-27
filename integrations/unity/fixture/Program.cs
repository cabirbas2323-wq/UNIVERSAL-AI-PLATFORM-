using System;
using System.Text.Json;
using Uap.Game;
using UnityEngine;

var emitWire = Array.IndexOf(args, "--wire") >= 0;
var root = new Transform();
var collider = new Collider();
collider.transform.Parent = root;
collider.Box = new Bounds {
    min = new Vector3(-2, 3, 4), max = new Vector3(2, 5, 8), size = new Vector3(4, 2, 4)
};
var hidden = new Collider();
hidden.transform.Parent = root;
var entries = new[] {
    new GameStatePublisher.Entry("opaque-1", "object", collider),
    new GameStatePublisher.Entry("opaque-hidden", "player", hidden)
};
var timestamp = DateTimeOffset.Parse("2026-12-27T00:00:00.000Z");
var share = true;
var publisher = new GameStatePublisher("fixture-room", "fixture-world", root,
    value => share && value == collider, () => timestamp);

var initial = Capture(1);
var box = initial.GetProperty("entities")[0];
Expect(box.GetProperty("z").GetSingle() == -8 && box.GetProperty("depth").GetSingle() == 4);
Expect(initial.GetProperty("truncated").GetBoolean() && hidden.Reads == 0);
timestamp = timestamp.AddMilliseconds(20);
collider.transform.position = new Vector3(0, 0, 1);
collider.Box = new Bounds {
    min = new Vector3(-2, 3, 5), max = new Vector3(2, 5, 9), size = new Vector3(4, 2, 4)
};
var moved = Capture(2);
Expect(moved.GetProperty("entities")[0].GetProperty("z").GetSingle() == -9);
Expect(moved.GetProperty("events")[0].GetProperty("kind").GetString() == "entity_moved");
timestamp = timestamp.AddMilliseconds(20);
share = false;
Expect(Capture(3).GetProperty("entities").GetArrayLength() == 0 && collider.Reads == 2);
if (!emitWire) Console.WriteLine("PASS compiled C# publisher using simulated Unity types: basis reflection, engine bounds interface, movement and consent revocation.");

JsonElement Capture(long tick)
{
    const string prefix = "UAP_UNITY_V1 ";
    var line = publisher.Capture(tick, false, entries);
    Expect(line.StartsWith(prefix, StringComparison.Ordinal));
    if (emitWire) Console.WriteLine(line);
    using var payload = JsonDocument.Parse(line.Substring(prefix.Length));
    return payload.RootElement.Clone();
}

static void Expect(bool condition)
{
    if (!condition) throw new Exception("Unity publisher fixture assertion failed.");
}
