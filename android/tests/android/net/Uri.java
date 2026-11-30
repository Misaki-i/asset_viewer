package android.net;
import java.net.*;
public class Uri {
    private final URI value;
    private Uri(String value) { this.value = URI.create(value); }
    public static Uri parse(String value) { return new Uri(value); }
    public String getPath() { return value.getPath(); }
    public String getQueryParameter(String key) {
        if (value.getRawQuery() == null) return null;
        for (String pair : value.getRawQuery().split("&")) { String[] parts = pair.split("=", 2); if (parts[0].equals(key)) return parts.length == 2 ? parts[1] : ""; }
        return null;
    }
    public static String encode(String value, String allowed) {
        try { return URLEncoder.encode(value, "UTF-8").replace("+", "%20").replace("%2F", "/"); }
        catch (Exception e) { throw new RuntimeException(e); }
    }
}
