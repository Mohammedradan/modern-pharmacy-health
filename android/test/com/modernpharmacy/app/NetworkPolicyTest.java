package com.modernpharmacy.app;

public final class NetworkPolicyTest {
    private static int assertions;

    private static void accepts(String input, String expected) {
        assertions++;
        String actual = NetworkPolicy.normalizeAddress(input);
        if (!expected.equals(actual)) {
            throw new AssertionError("Expected " + expected + " for [" + input + "], got " + actual);
        }
    }

    private static void rejects(String input) {
        assertions++;
        String actual = NetworkPolicy.normalizeAddress(input);
        if (actual != null) throw new AssertionError("Expected rejection for [" + input + "], got " + actual);
    }

    public static void main(String[] args) {
        String example = NetworkPolicy.exampleLanAddress();
        if (!"http://192.168.1.10:3210".equals(example)) {
            throw new AssertionError("The LAN example must point to the public web-client port 3210, got " + example);
        }
        accepts(example, "http://192.168.1.10:3210/");
        accepts("https://pharmacy.example.test", "https://pharmacy.example.test/");
        accepts(" HTTPS://pharmacy.example.test:8443/ ", "https://pharmacy.example.test:8443/");
        accepts("192.168.1.10:3211", "http://192.168.1.10:3211/");
        accepts("http://10.0.0.8", "http://10.0.0.8/");
        accepts("http://172.16.0.1", "http://172.16.0.1/");
        accepts("http://172.31.255.254", "http://172.31.255.254/");
        accepts("http://192.168.0.1/", "http://192.168.0.1/");

        rejects(null);
        rejects("");
        rejects("   ");
        // Reject public HTTP and local addresses outside RFC1918 LAN ranges.
        rejects("http://example.com");
        rejects("http://8.8.8.8");
        rejects("http://127.0.0.1");
        rejects("http://169.254.1.2");
        rejects("http://172.15.0.1");
        rejects("http://172.32.0.1");
        rejects("http://192.167.1.1");
        rejects("http://192.168.1.256");
        rejects("http://192.168.01.1");
        rejects("http://localhost");
        rejects("http://[::1]");
        rejects("https://user:pass@pharmacy.example.test");
        rejects("https://pharmacy.example.test/path");
        rejects("https://pharmacy.example.test?token=x");
        rejects("https://pharmacy.example.test#fragment");
        rejects("https://pharmacy.example.test:0");
        rejects("https://pharmacy.example.test:65536");
        rejects("ftp://pharmacy.example.test");
        rejects("not a valid address");

        System.out.println("Android network policy: " + assertions + " assertions passed.");
    }
}
