package com.assetviewer.android;
import android.content.Context;
import java.nio.charset.StandardCharsets;
/** Test-only vault. Production uses the Android Keystore implementation in src/. */
final class AndroidTokenVault implements GitHubLibrary.Secrets {
    AndroidTokenVault(Context context) { }
    public String seal(String text) { return text.isEmpty() ? "" : "test-vault:" + java.util.Base64.getEncoder().encodeToString(text.getBytes(StandardCharsets.UTF_8)); }
    public String open(String sealed) { return sealed.isEmpty() ? "" : new String(java.util.Base64.getDecoder().decode(sealed.substring(11)), StandardCharsets.UTF_8); }
}
