package com.modernpharmacy.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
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
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;

public final class MainActivity extends Activity {
    private static final int BRAND = 0xff00594c;
    private static final int DARK = 0xff004d40;
    private static final int INK = 0xff14332e;
    private static final int MUTED = 0xff546e7a;
    private static final int PAGE = 0xfff4f9f9;
    private static final int PICK_IMAGE = 12;

    private FrameLayout body;
    private SharedPreferences settings;
    private WebView web;
    private ProgressView progress;
    private Uri current;
    private ValueCallback<Uri[]> picker;
    private Uri pendingCameraUri;
    private boolean pendingCameraCapture;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(PAGE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getWindow().setNavigationBarColor(PAGE);
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        } else {
            // Android 7.x has no light-navigation-bar flag; keep the navigation
            // bar dark there so its system icons retain readable contrast.
            getWindow().setNavigationBarColor(DARK);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        settings = getSharedPreferences("pharmacy.connection", MODE_PRIVATE);
        LinearLayout root = column();
        root.setBackgroundColor(PAGE);
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        bar.setPadding(dp(14), 0, dp(14), 0);
        bar.setBackgroundColor(Color.WHITE);
        bar.setElevation(dp(1));

        TextView mark = text("✚", 18, Color.WHITE);
        mark.setGravity(Gravity.CENTER);
        mark.setBackground(background(BRAND, 11, null));
        bar.addView(mark, new LinearLayout.LayoutParams(dp(38), dp(38)));

        LinearLayout identity = column();
        identity.setGravity(Gravity.CENTER_VERTICAL);
        TextView name = text("الصيدلية الحديثة", 16, INK);
        name.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        identity.addView(name, new LinearLayout.LayoutParams(-1, -2));
        TextView subtitle = text("نظام إدارة الصيدلية", 11, MUTED);
        identity.addView(subtitle, new LinearLayout.LayoutParams(-1, -2));
        LinearLayout.LayoutParams identityParams = new LinearLayout.LayoutParams(0, -2, 1);
        identityParams.setMargins(dp(10), 0, dp(8), 0);
        bar.addView(identity, identityParams);

        TextView connection = text("إعداد الاتصال", 13, BRAND);
        connection.setGravity(Gravity.CENTER);
        connection.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        connection.setPadding(dp(12), 0, dp(12), 0);
        connection.setMinHeight(dp(40));
        connection.setBackground(background(0xffe0f2f1, 11, 0xffb2dfdb));
        connection.setContentDescription("فتح إعدادات الاتصال");
        connection.setOnClickListener(v -> configuration(null));
        bar.addView(connection, new LinearLayout.LayoutParams(-2, dp(40)));

        root.addView(bar, new LinearLayout.LayoutParams(-1, dp(62)));
        View divider = new View(this);
        divider.setBackgroundColor(0xffe5ebea);
        root.addView(divider, new LinearLayout.LayoutParams(-1, dp(1)));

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
        cancelPendingPicker();
        PrescriptionFileProvider.clearCameraCache(this);
        body.removeAllViews();

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setClipToPadding(false);
        LinearLayout sheet = column();
        sheet.setPadding(dp(22), dp(28), dp(22), dp(28));
        sheet.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.CENTER_VERTICAL);
        scroll.addView(sheet);

        TextView logo = text("✚", 30, Color.WHITE);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(background(BRAND, 18, null));
        sheet.addView(logo, new LinearLayout.LayoutParams(dp(60), dp(60)));

        TextView eyebrow = text("إعداد آمن للاتصال", 13, BRAND);
        eyebrow.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        eyebrow.setGravity(Gravity.CENTER);
        add(sheet, eyebrow, 14);

        TextView heading = text("اتصل بنظام الصيدلية", 27, INK);
        heading.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        heading.setGravity(Gravity.CENTER);
        add(sheet, heading, 5);

        TextView intro = text("شغّل خادم الصيدلية على الكمبيوتر، ثم أدخل عنوان الويب الظاهر في نافذة التشغيل. للاتصال المحلي، وصّل الهاتف والكمبيوتر بالشبكة نفسها.", 15, MUTED);
        intro.setGravity(Gravity.CENTER);
        add(sheet, intro, 8);

        LinearLayout panel = column();
        panel.setPadding(dp(17), dp(16), dp(17), dp(16));
        panel.setBackground(background(Color.WHITE, 18, 0xffe5ebea));
        panel.setElevation(dp(2));
        LinearLayout.LayoutParams panelLayout = new LinearLayout.LayoutParams(
                Math.min(dp(520), getResources().getDisplayMetrics().widthPixels - dp(44)), -2);
        panelLayout.topMargin = dp(20);
        panelLayout.gravity = Gravity.CENTER_HORIZONTAL;
        sheet.addView(panel, panelLayout);

        TextView label = text("عنوان الخادم", 15, INK);
        label.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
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
        address.setHint(NetworkPolicy.exampleLanAddress());
        address.setText(current != null ? current.toString() : settings.getString("address", ""));
        address.setPadding(dp(12), dp(10), dp(12), dp(10));
        address.setBackground(background(0xfff9fbfb, 11, 0xffcfdbd9));
        address.setContentDescription("عنوان خادم الصيدلية");
        add(panel, address, 7);

        TextView hint = text("عنوان الويب المحلي يستخدم المنفذ 3210، وليس منفذ API الداخلي 3211.", 12, MUTED);
        add(panel, hint, 5);

        TextView error = text(message == null ? "" : message, 14, 0xffc62828);
        error.setPadding(dp(10), dp(8), dp(10), dp(8));
        error.setBackground(background(0xffffebee, 9, 0xffffcdd2));
        error.setVisibility(message == null ? View.GONE : View.VISIBLE);
        add(panel, error, 8);

        Button open = new Button(this);
        open.setText("اتصال بالخادم");
        open.setTextSize(16);
        open.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        open.setTextColor(Color.WHITE);
        open.setAllCaps(false);
        open.setMinHeight(dp(50));
        open.setBackground(background(BRAND, 12, null));
        open.setOnClickListener(v -> {
            String value = address.getText().toString().trim();
            Uri uri = validAddress(value);
            if (uri == null) {
                error.setText("أدخل عنوان HTTPS أو عنوان IPv4 محليًا صالحًا مثل المثال.");
                error.setVisibility(View.VISIBLE);
                return;
            }
            InputMethodManager keyboard = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            keyboard.hideSoftInputFromWindow(address.getWindowToken(), 0);
            connect(uri.toString());
        });
        add(panel, open, 12);
        address.setOnEditorActionListener((v, action, event) -> {
            if (action != EditorInfo.IME_ACTION_GO) return false;
            open.performClick();
            return true;
        });

        TextView security = text("الإنتاج يتطلب HTTPS. يسمح باتصال HTTP فقط بعنوان IPv4 خاص في نسخة التطوير المحلية.", 13, MUTED);
        security.setGravity(Gravity.CENTER);
        add(sheet, security, 17);
        sheet.setFocusableInTouchMode(true);
        body.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        sheet.requestFocus();
    }

    static Uri validAddress(String raw) {
        String normalized = NetworkPolicy.normalizeAddress(raw);
        return normalized == null ? null : Uri.parse(normalized);
    }

    private static int effectivePort(Uri address) {
        return address.getPort() >= 0 ? address.getPort() : "https".equals(address.getScheme()) ? 443 : 80;
    }

    private boolean sameOrigin(Uri address) {
        return current != null && current.getScheme().equals(address.getScheme()) &&
                current.getHost().equalsIgnoreCase(address.getHost()) && effectivePort(current) == effectivePort(address);
    }

    private static boolean isApprovedExternalLink(Uri address) {
        if (!"https".equals(address.getScheme()) || effectivePort(address) != 443 || address.getUserInfo() != null) return false;
        String host = address.getHost();
        return "gesund.bund.de".equalsIgnoreCase(host) || "www.nhs.uk".equalsIgnoreCase(host) ||
                "medlineplus.gov".equalsIgnoreCase(host) || "wa.me".equalsIgnoreCase(host) ||
                "api.whatsapp.com".equalsIgnoreCase(host);
    }

    private static boolean isApprovedTelephoneLink(Uri address) {
        if (!"tel".equalsIgnoreCase(address.getScheme())) return false;
        String number = address.getSchemeSpecificPart();
        return number != null && number.matches("\\+?[0-9][0-9() .-]{2,24}");
    }

    private void connect(String value) {
        Uri address = validAddress(value);
        if (address == null) { configuration("عنوان الخادم غير صالح."); return; }
        current = address;
        body.removeAllViews();
        web = new WebView(this);
        web.setBackgroundColor(PAGE);
        WebSettings webSettings = web.getSettings();
        // Layout hint for all same-origin pages: this activity already provides the toolbar.
        webSettings.setUserAgentString(webSettings.getUserAgentString() + " ModernPharmacyApp");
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
                if (request.isForMainFrame() && request.hasGesture() && (isApprovedExternalLink(link) || isApprovedTelephoneLink(link))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, link));
                    } catch (ActivityNotFoundException | SecurityException unavailable) {
                        Toast.makeText(MainActivity.this, "لا يوجد تطبيق متاح لفتح الرابط.", Toast.LENGTH_SHORT).show();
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
                // A second chooser request must close the previous callback before replacing it.
                cancelPendingPicker();
                picker = response;
                if (params != null && params.isCaptureEnabled() && launchCameraCapture()) return true;
                if (launchGalleryPicker()) return true;
                completePicker(null);
                Toast.makeText(MainActivity.this, "يتعذر فتح الكاميرا أو معرض الصور.", Toast.LENGTH_SHORT).show();
                return true;
            }
        });
        body.addView(web, new FrameLayout.LayoutParams(-1, -1));
        progress = new ProgressView();
        body.addView(progress.label, new FrameLayout.LayoutParams(-1, -1));
        web.loadUrl(current.toString());
    }

    private boolean launchGalleryPicker() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/jpeg", "image/png", "image/webp", "application/pdf"});
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(intent, PICK_IMAGE);
            pendingCameraCapture = false;
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }

    private boolean launchCameraCapture() {
        Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        try {
            Uri output = PrescriptionFileProvider.createCameraUri(this);
            pendingCameraUri = output;
            pendingCameraCapture = true;
            intent.putExtra(MediaStore.EXTRA_OUTPUT, output);
            intent.setClipData(ClipData.newUri(getContentResolver(), "prescription-camera", output));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            startActivityForResult(intent, PICK_IMAGE);
            return true;
        } catch (ActivityNotFoundException | SecurityException | java.io.IOException unavailable) {
            discardPendingCameraFile();
            return false;
        }
    }

    private void completePicker(Uri[] values) {
        ValueCallback<Uri[]> callback = picker;
        picker = null;
        if (callback != null) callback.onReceiveValue(values);
    }

    private void discardPendingCameraFile() {
        Uri output = pendingCameraUri;
        pendingCameraUri = null;
        pendingCameraCapture = false;
        if (output != null) {
            try { getContentResolver().delete(output, null, null); }
            catch (RuntimeException ignored) { /* Best-effort cleanup of a temporary cache file. */ }
        }
    }

    private void cancelPendingPicker() {
        completePicker(null);
        discardPendingCameraFile();
    }

    private boolean isSupportedImage(Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme())) return false;
        String type = getContentResolver().getType(uri);
        return "image/jpeg".equalsIgnoreCase(type) || "image/png".equalsIgnoreCase(type) ||
                "image/webp".equalsIgnoreCase(type) || "application/pdf".equalsIgnoreCase(type);
    }

    private boolean hasCameraImage(Uri uri) {
        if (!isSupportedImage(uri)) return false;
        try (android.os.ParcelFileDescriptor descriptor = getContentResolver().openFileDescriptor(uri, "r")) {
            return descriptor != null && descriptor.getStatSize() > 0;
        } catch (java.io.IOException | SecurityException unavailable) {
            return false;
        }
    }

    private final class ProgressView {
        final View label;

        ProgressView() {
            LinearLayout card = column();
            card.setGravity(Gravity.CENTER);
            card.setPadding(dp(24), dp(24), dp(24), dp(24));
            card.setBackgroundColor(PAGE);

            ProgressBar spinner = new ProgressBar(MainActivity.this);
            spinner.setIndeterminate(true);
            spinner.setIndeterminateTintList(ColorStateList.valueOf(BRAND));
            LinearLayout.LayoutParams spinnerParams = new LinearLayout.LayoutParams(dp(42), dp(42));
            spinnerParams.gravity = Gravity.CENTER_HORIZONTAL;
            card.addView(spinner, spinnerParams);

            TextView title = text("جارٍ الاتصال بالصيدلية…", 17, INK);
            title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            title.setGravity(Gravity.CENTER);
            add(card, title, 16);

            TextView detail = text("يتم التحقق من عنوان الخادم وتحميل الصفحة.", 13, MUTED);
            detail.setGravity(Gravity.CENTER);
            add(card, detail, 5);
            label = card;
        }

        void hide() { label.setVisibility(View.GONE); }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_IMAGE || picker == null) return;

        Uri selected = null;
        boolean cameraResult = pendingCameraCapture;
        Uri cameraOutput = pendingCameraUri;
        if (resultCode == RESULT_OK) {
            if (cameraResult && hasCameraImage(cameraOutput)) {
                selected = cameraOutput;
                pendingCameraUri = null; // The WebView now owns this temporary content URI.
            } else if (!cameraResult && data != null && isSupportedImage(data.getData())) {
                selected = data.getData();
            }
        }
        pendingCameraCapture = false;
        if (cameraOutput != null && selected == null) {
            try { getContentResolver().delete(cameraOutput, null, null); }
            catch (RuntimeException ignored) { /* Best-effort cleanup on cancellation or failed capture. */ }
        }
        completePicker(selected == null ? null : new Uri[]{selected});
        if (resultCode == RESULT_OK && selected == null) {
            Toast.makeText(this, "لم يتم اختيار مرفق صالح.", Toast.LENGTH_SHORT).show();
        }
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        cancelPendingPicker();
        if (web != null) { web.setWebChromeClient(null); web.destroy(); web = null; }
        PrescriptionFileProvider.clearCameraCache(this);
        super.onDestroy();
    }
}
