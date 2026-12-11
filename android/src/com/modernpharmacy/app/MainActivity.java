package com.modernpharmacy.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.net.URI;
import java.io.ByteArrayInputStream;

public final class MainActivity extends Activity {
    private static final int TEAL = 0xff087b68;
    private static final int DARK = 0xff073e45;
    private static final int INK = 0xff142f32;
    private static final int MUTED = 0xff526766;
    private static final int PAGE = 0xfff5f8f7;
    private static final int PICK_IMAGE = 12;

    private FrameLayout body;
    private SharedPreferences settings;
    private WebView web;
    private ProgressView progress;
    private Uri current;
    private ValueCallback<Uri[]> picker;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(DARK);
        getWindow().setNavigationBarColor(DARK);
        settings = getSharedPreferences("pharmacy.connection", MODE_PRIVATE);
        LinearLayout root = column();
        root.setBackgroundColor(PAGE);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(14), 0, dp(14), 0);
        bar.setBackgroundColor(DARK);
        TextView name = text("✚  الصيدلية الحديثة", 17, Color.WHITE);
        name.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        bar.addView(name, new LinearLayout.LayoutParams(0, -1, 1));
        name.setGravity(Gravity.CENTER_VERTICAL | Gravity.RIGHT);
        TextView connection = text("الاتصال", 15, Color.WHITE);
        connection.setGravity(Gravity.CENTER);
        connection.setPadding(dp(10), 0, dp(10), 0);
        connection.setOnClickListener(v -> configuration(null));
        bar.addView(connection, new LinearLayout.LayoutParams(-2, -1));
        root.addView(bar, new LinearLayout.LayoutParams(-1, dp(52)));

        body = new FrameLayout(this);
        root.addView(body, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(root);
        String stored = settings.getString("address", "");
        if (stored.isEmpty()) configuration(null);
        else connect(stored);
    }

    private int dp(int pixels) { return Math.round(pixels * getResources().getDisplayMetrics().density); }

    private LinearLayout column() {
        LinearLayout stack = new LinearLayout(this);
        stack.setOrientation(LinearLayout.VERTICAL);
        return stack;
    }

    private TextView text(String content, int size, int color) {
        TextView label = new TextView(this);
        label.setText(content);
        label.setTextSize(size);
        label.setTextColor(color);
        label.setGravity(Gravity.RIGHT);
        return label;
    }

    private GradientDrawable background(int color, int radius, Integer stroke) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        if (stroke != null) shape.setStroke(dp(1), stroke);
        return shape;
    }

    private void add(LinearLayout parent, View child, int gap) {
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
        layout.topMargin = dp(gap);
        parent.addView(child, layout);
    }

    private void configuration(String message) {
        if (web != null) {
            web.stopLoading();
            web.setWebChromeClient(null);
            body.removeView(web);
            web.destroy();
            web = null;
        }
        if (picker != null) { picker.onReceiveValue(null); picker = null; }
        body.removeAllViews();

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout sheet = column();
        sheet.setPadding(dp(22), dp(34), dp(22), dp(24));
        sheet.setGravity(Gravity.CENTER_VERTICAL);
        scroll.addView(sheet);

        TextView logo = text("✚", 32, Color.WHITE);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(background(TEAL, 17, null));
        sheet.addView(logo, new LinearLayout.LayoutParams(dp(58), dp(58)));
        TextView heading = text("اتصل بالصيدلية", 30, INK);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        add(sheet, heading, 16);
        add(sheet, text("شغّل خادم الصيدلية على الكمبيوتر ثم أدخل العنوان الظاهر في نافذته. للتجربة المحلية، وصّل الهاتف والكمبيوتر بالشبكة نفسها.", 16, MUTED), 7);

        LinearLayout panel = column();
        panel.setPadding(dp(16), dp(15), dp(16), dp(14));
        panel.setBackground(background(Color.WHITE, 18, 0xffdce8e4));
        add(sheet, panel, 19);
        TextView label = text("عنوان الخادم", 15, INK);
        add(panel, label, 0);
        EditText address = new EditText(this);
        address.setId(View.generateViewId());
        label.setLabelFor(address.getId());
        address.setSingleLine(true);
        address.setTextDirection(View.TEXT_DIRECTION_LTR);
        address.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        address.setGravity(Gravity.LEFT | Gravity.CENTER_VERTICAL);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setImeOptions(EditorInfo.IME_ACTION_GO);
        address.setTextSize(16);
        address.setTextColor(INK);
        address.setHint("http://192.168.1.10:3211");
        address.setText(current != null ? current.toString() : settings.getString("address", ""));
        address.setPadding(dp(12), dp(9), dp(12), dp(9));
        address.setBackground(background(PAGE, 10, 0xffcedfd9));
        add(panel, address, 6);
        TextView error = text(message == null ? "" : message, 14, 0xffa2352c);
        error.setVisibility(message == null ? View.GONE : View.VISIBLE);
        add(panel, error, 6);
        Button open = new Button(this);
        open.setText("اتصال");
        open.setTextSize(16);
        open.setTextColor(Color.WHITE);
        open.setAllCaps(false);
        open.setMinHeight(dp(46));
        open.setBackground(background(TEAL, 11, null));
        open.setOnClickListener(v -> {
            String value = address.getText().toString().trim();
            Uri uri = validAddress(value);
            if (uri == null) {
                error.setText("أدخل عنوان HTTPS أو عنوان IPv4 محليًا مثل المثال.");
                error.setVisibility(View.VISIBLE);
                return;
            }
            InputMethodManager keyboard = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            keyboard.hideSoftInputFromWindow(address.getWindowToken(), 0);
            connect(uri.toString());
        });
        add(panel, open, 10);
        address.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            open.performClick();
            return true;
        });
        add(sheet, text("النسخة التجريبية مخصصة للبيانات والوصفات الوهمية.", 14, MUTED), 14);
        sheet.setFocusableInTouchMode(true);
        body.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        sheet.requestFocus();
    }

    static Uri validAddress(String raw) {
        try {
            if (raw.isEmpty()) return null;
            URI parsed = new URI(raw.contains("://") ? raw : "http://" + raw);
            String scheme = parsed.getScheme().toLowerCase(java.util.Locale.ROOT);
            String host = parsed.getHost();
            int port = parsed.getPort();
            if (host == null || parsed.getRawUserInfo() != null || parsed.getRawQuery() != null ||
                    parsed.getRawFragment() != null || port > 65535 || port == 0) return null;
            if (!"https".equals(scheme) && !("http".equals(scheme) && privateIpv4(host))) return null;
            if (!parsed.getRawPath().isEmpty() && !"/".equals(parsed.getRawPath())) return null;
            return Uri.parse(new URI(scheme, null, host, port, "/", null, null).toASCIIString());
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
            octets[i] = Integer.parseInt(parts[i]);
            if (octets[i] > 255) return false;
        }
        return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
                (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
    }

    private static int effectivePort(Uri address) {
        return address.getPort() >= 0 ? address.getPort() : "https".equals(address.getScheme()) ? 443 : 80;
    }

    private boolean sameOrigin(Uri address) {
        return current != null && current.getScheme().equals(address.getScheme()) &&
                current.getHost().equalsIgnoreCase(address.getHost()) && effectivePort(current) == effectivePort(address);
    }

    private static boolean isHealthSource(Uri address) {
        if (!"https".equals(address.getScheme()) || effectivePort(address) != 443 || address.getUserInfo() != null) return false;
        String host = address.getHost();
        return "gesund.bund.de".equalsIgnoreCase(host) || "www.nhs.uk".equalsIgnoreCase(host) ||
                "medlineplus.gov".equalsIgnoreCase(host);
    }

    private void connect(String value) {
        Uri address = validAddress(value);
        if (address == null) { configuration("عنوان الخادم غير صالح."); return; }
        current = address;
        body.removeAllViews();
        web = new WebView(this);
        web.setBackgroundColor(PAGE);
        WebSettings webSettings = web.getSettings();
        webSettings.setJavaScriptEnabled(true);
        webSettings.setAllowFileAccess(false);
        webSettings.setDomStorageEnabled(true);
        webSettings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri resource = request.getUrl();
                if (request.isForMainFrame() || sameOrigin(resource)) return null;
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked",
                        java.util.Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(new byte[0]));
            }

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri link = request.getUrl();
                if (sameOrigin(link)) return false;
                if (request.isForMainFrame() && request.hasGesture() && isHealthSource(link)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, link));
                    } catch (ActivityNotFoundException unavailable) {
                        Toast.makeText(MainActivity.this, "لا يوجد متصفح لفتح المصدر.", Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (web == view && sameOrigin(Uri.parse(url))) {
                    progress.hide();
                    settings.edit().putString("address", current.toString()).apply();
                }
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && web == view) {
                    view.post(() -> { if (web == view) configuration("تعذر الوصول إلى الخادم. تأكد من تشغيله ومن العنوان والشبكة."); });
                }
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && web == view) {
                    view.post(() -> { if (web == view) configuration("أعاد الخادم خطأً. تحقق من عنوان خادم الصيدلية."); });
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> response, FileChooserParams params) {
                if (picker != null) picker.onReceiveValue(null);
                picker = response;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png"});
                try {
                    startActivityForResult(intent, PICK_IMAGE);
                } catch (ActivityNotFoundException unavailable) {
                    picker.onReceiveValue(null);
                    picker = null;
                    Toast.makeText(MainActivity.this, "يتعذر فتح مستعرض الصور.", Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
        body.addView(web, new FrameLayout.LayoutParams(-1, -1));
        progress = new ProgressView();
        body.addView(progress.label, new FrameLayout.LayoutParams(-1, -1));
        web.loadUrl(current.toString());
    }

    private final class ProgressView {
        final TextView label = text("جارٍ الاتصال بالصيدلية…", 16, MUTED);
        ProgressView() {
            label.setGravity(Gravity.CENTER);
            label.setBackgroundColor(PAGE);
        }
        void hide() { label.setVisibility(View.GONE); }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_IMAGE || picker == null) return;
        ValueCallback<Uri[]> callback = picker;
        picker = null;
        Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
        callback.onReceiveValue(uri != null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        if (picker != null) { picker.onReceiveValue(null); picker = null; }
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
