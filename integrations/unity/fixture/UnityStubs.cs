// Narrow API fixture. Uses no Unity assemblies and makes no engine claims.
using System.Text.Json;

namespace UnityEngine
{
    public sealed class Transform
    {
        public Transform Parent;
        public Vector3 position;
        public static implicit operator bool(Transform value) => value != null;

        public bool IsChildOf(Transform root)
        {
            for (Transform current = this; current != null; current = current.Parent)
                if (current == root) return true;
            return false;
        }
    }

    public struct Vector3
    {
        public float x, y, z;
        public Vector3(float x, float y, float z) { this.x = x; this.y = y; this.z = z; }
    }

    public struct Bounds
    {
        public Vector3 min, max, size;
    }

    public sealed class GameObject
    {
        public bool activeInHierarchy = true;
    }

    public sealed class Collider
    {
        public bool enabled = true;
        public Transform transform = new Transform();
        public GameObject gameObject = new GameObject();
        public Bounds Box;
        public int Reads;
        public Bounds bounds { get { Reads++; return Box; } }
        public static implicit operator bool(Collider value) => value != null;
    }

    public static class JsonUtility
    {
        public static string ToJson(object value) => JsonSerializer.Serialize(value, new JsonSerializerOptions { IncludeFields = true });
    }
}
