package android.content;
import java.util.*;
public class SharedPreferences {
    private final Map<String, Set<String>> values = new HashMap<>();
    public Set<String> getStringSet(String key, Set<String> fallback) { return values.getOrDefault(key, fallback); }
    public Editor edit() { return new Editor(); }
    public class Editor {
        public Editor putStringSet(String key, Set<String> value) { values.put(key, new HashSet<>(value)); return this; }
        public boolean commit() { return true; }
    }
}
