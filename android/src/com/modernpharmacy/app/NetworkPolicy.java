package com.modernpharmacy.app;

import java.net.URI;
import java.util.Locale;

/** Pure-Java URL policy shared by the Android connection screen and host-side tests. */
/** Cleartext HTTP is permitted only for RFC1918 private IPv4 LAN hosts. */
final class NetworkPolicy {
    private static final int DEFAULT_WEB_PORT = 3210;

    private NetworkPolicy() {}

    static String exampleLanAddress() {
        // start-phone.mjs exposes the web client on 3210; 3211 is API-only.
        return "http://192.168.1.10:" + DEFAULT_WEB_PORT;
    }

    static String normalizeAddress(String raw) {
        try {
            if (raw == null) return null;
            String value = raw.trim();
            if (value.isEmpty()) return null;
            URI parsed = new URI(value.contains("://") ? value : "http://" + value);
            String scheme = parsed.getScheme();
            if (scheme == null) return null;
            scheme = scheme.toLowerCase(Locale.ROOT);
            String host = parsed.getHost();
            int port = parsed.getPort();
            if (host == null || parsed.getRawUserInfo() != null || parsed.getRawQuery() != null ||
                    parsed.getRawFragment() != null || port > 65535 || port == 0) return null;
            if (!"https".equals(scheme) && !("http".equals(scheme) && privateIpv4(host))) return null;
            String path = parsed.getRawPath();
            if (path != null && !path.isEmpty() && !"/".equals(path)) return null;
            return new URI(scheme, null, host, port, "/", null, null).toASCIIString();
        } catch (Exception invalid) {
            return null;
        }
    }

    private static boolean privateIpv4(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return false;
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            if (!parts[i].matches("0|[1-9][0-9]{0,2}")) return false;
            try { octets[i] = Integer.parseInt(parts[i]); }
            catch (NumberFormatException invalid) { return false; }
            if (octets[i] > 255) return false;
        }
        return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
                (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
    }
}
