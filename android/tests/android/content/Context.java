package android.content;
import java.io.File;
import java.util.*;
/** Minimal JVM test double; the APK compiles against the real Android SDK. */
public class Context {
    public static final int MODE_PRIVATE = 0;
    private final File root;
    private final SharedPreferences prefs = new SharedPreferences();
    public Context(File root) { this.root = root; }
    public File getFilesDir() { return root; }
    public SharedPreferences getSharedPreferences(String name, int mode) { return prefs; }
}
