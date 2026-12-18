package com.sounak.attendance;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {

    private static final String FILE_NAME = "attendance.json";
    private static final String LIGHT_BG = "#F3EFE4";
    private static final String DARK_BG = "#111713";
    private static final String STATUS_BG = "#1B2A25";
    private static final String STATUS_BG_DARK = "#16201B";
    private static final String ACCENT = "#1F6B57";
    private static final int REQ_CSV = 41;
    private static final int REQ_PHOTO = 42;
    private static final int REQ_NOTIFY = 43;

    private WebView web;
    private File dataFile;
    private View splash;
    private boolean splashHidden;
    private boolean webLoaded;
    private String pendingOpen;
    private String pendingCsv;
    private String pendingCsvName;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        dataFile = new File(getFilesDir(), FILE_NAME);
        Notifications.ensureChannel(this);

        if (getIntent() != null && getIntent().getStringExtra("open") != null) {
            pendingOpen = getIntent().getStringExtra("open");
        }

        FrameLayout root = new FrameLayout(this);
        int bg = Color.parseColor(isDarkMode() ? DARK_BG : LIGHT_BG);
        root.setBackgroundColor(bg);

        WebView.setWebContentsDebuggingEnabled(false);
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(false);
        settings.setTextZoom(100);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        if (Build.VERSION.SDK_INT >= 29) {
            settings.setForceDark(WebSettings.FORCE_DARK_OFF);
        }

        web.setBackgroundColor(bg);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        splash = buildSplash(bg);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "appassets.local".equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) path = "/index.html";
                    try {
                        InputStream stream = getAssets().open(path.substring(1));
                        return new WebResourceResponse(mimeFor(path), "UTF-8", 200, "OK", null, stream);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                                new java.io.ByteArrayInputStream(new byte[0]));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                hideSplash();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                hideSplash();
                webLoaded = true;
                if (pendingOpen != null) {
                    String target = pendingOpen;
                    pendingOpen = null;
                    evaluateJs("window.__openTab && window.__openTab(" + JSONObject.quote(target) + ")");
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) hideSplash();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage message) {
                android.util.Log.d("AttendanceWeb", message.message() + " @" + message.lineNumber());
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "AndroidApp");

        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(splash, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().getDecorView().setForceDarkAllowed(false);
        }
        styleSystemBars();
        web.loadUrl("https://appassets.local/index.html");
    }

    private static String mimeFor(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".gz")) return "application/gzip";
        return "application/octet-stream";
    }

    private View buildSplash(int bg) {
        float density = getResources().getDisplayMetrics().density;
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setBackgroundColor(bg);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        LinearLayout.LayoutParams logoParams =
                new LinearLayout.LayoutParams((int) (84 * density), (int) (84 * density));
        logoParams.bottomMargin = (int) (16 * density);
        layout.addView(logo, logoParams);

        TextView name = new TextView(this);
        name.setText(R.string.app_name);
        name.setTextSize(20);
        name.setTypeface(Typeface.create("serif", Typeface.BOLD));
        name.setTextColor(Color.parseColor(isDarkMode() ? "#E9EDE3" : "#1E2925"));
        name.setGravity(Gravity.CENTER);
        layout.addView(name);

        ProgressBar progress = new ProgressBar(this);
        progress.setIndeterminateTintList(ColorStateList.valueOf(Color.parseColor(ACCENT)));
        LinearLayout.LayoutParams progressParams =
                new LinearLayout.LayoutParams((int) (26 * density), (int) (26 * density));
        progressParams.topMargin = (int) (22 * density);
        layout.addView(progress, progressParams);

        return layout;
    }

    private void hideSplash() {
        if (splashHidden || splash == null) return;
        splashHidden = true;
        splash.animate().alpha(0f).setDuration(200)
                .withEndAction(() -> splash.setVisibility(View.GONE)).start();
    }

    private boolean isDarkMode() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    private void styleSystemBars() {
        Window window = getWindow();
        boolean dark = isDarkMode();
        window.setStatusBarColor(Color.parseColor(dark ? STATUS_BG_DARK : STATUS_BG));
        window.setNavigationBarColor(Color.parseColor(dark ? DARK_BG : LIGHT_BG));

        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                int appearance = dark ? 0 : WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(appearance, mask);
            }
        } else if (Build.VERSION.SDK_INT >= 26) {
            int flags = window.getDecorView().getSystemUiVisibility();
            flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (dark) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            } else {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        boolean dark = (newConfig.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        int bg = Color.parseColor(dark ? DARK_BG : LIGHT_BG);
        ((FrameLayout) web.getParent()).setBackgroundColor(bg);
        web.setBackgroundColor(bg);
        styleSystemBars();
        if (web != null) {
            web.evaluateJavascript("window.__setDark && window.__setDark(" + dark + ")", null);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getStringExtra("open") != null) {
            String target = intent.getStringExtra("open");
            if (webLoaded) {
                evaluateJs("window.__openTab && window.__openTab(" + JSONObject.quote(target) + ")");
            } else {
                pendingOpen = target;
            }
        }
    }

    @Override
    protected void onPause() {
        if (web != null) {
            web.evaluateJavascript("window.__flushSave && window.__flushSave()", null);
        }
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript(
                "(window.__androidBack && window.__androidBack()) ? 1 : 0",
                value -> {
                    if (!"1".equals(value)) {
                        finish();
                    }
                });
    }

    private void evaluateJs(String javascript) {
        if (web == null) return;
        runOnUiThread(() -> web.evaluateJavascript(javascript, null));
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_CSV) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null && pendingCsv != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out == null) throw new IllegalStateException("No output stream");
                    out.write(pendingCsv.getBytes(StandardCharsets.UTF_8));
                    Toast.makeText(this, "CSV saved", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(this, "Could not save the CSV", Toast.LENGTH_SHORT).show();
                }
            }
            pendingCsv = null;
            pendingCsvName = null;
        } else if (requestCode == REQ_PHOTO) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                sendPhoto(data.getData());
            } else {
                evaluateJs("window.__photoCancelled && window.__photoCancelled()");
            }
        }
    }

    private void sendPhoto(Uri uri) {
        new Thread(() -> {
            try {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    BitmapFactory.decodeStream(in, null, bounds);
                }

                int sample = 1;
                while (bounds.outWidth / sample > 1800 || bounds.outHeight / sample > 1800) {
                    sample *= 2;
                }
                BitmapFactory.Options options = new BitmapFactory.Options();
                options.inSampleSize = sample;
                Bitmap bitmap;
                try (InputStream in = getContentResolver().openInputStream(uri)) {
                    bitmap = BitmapFactory.decodeStream(in, null, options);
                }
                if (bitmap == null) throw new IllegalStateException("Could not read photo");

                int max = 2400;
                if (bitmap.getWidth() > max || bitmap.getHeight() > max) {
                    float scale = Math.min(max / (float) bitmap.getWidth(), max / (float) bitmap.getHeight());
                    Bitmap scaled = Bitmap.createScaledBitmap(bitmap,
                            Math.round(bitmap.getWidth() * scale),
                            Math.round(bitmap.getHeight() * scale), true);
                    if (scaled != bitmap) bitmap.recycle();
                    bitmap = scaled;
                }

                ByteArrayOutputStream out = new ByteArrayOutputStream();
                bitmap.compress(Bitmap.CompressFormat.JPEG, 90, out);
                bitmap.recycle();
                String dataUrl = "data:image/jpeg;base64,"
                        + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                evaluateJs("window.__photoPicked && window.__photoPicked("
                        + JSONObject.quote(dataUrl) + ")");
            } catch (Exception e) {
                evaluateJs("window.__photoCancelled && window.__photoCancelled()");
            }
        }).start();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFY) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            evaluateJs("window.__notifyPermission && window.__notifyPermission(" + granted + ")");
        }
    }

    private class Bridge {

        @JavascriptInterface
        public boolean isDark() {
            return isDarkMode();
        }

        @JavascriptInterface
        public String load() {
            if (!dataFile.exists()) return null;
            try (FileInputStream in = new FileInputStream(dataFile);
                 ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    out.write(buffer, 0, read);
                }
                return out.toString(StandardCharsets.UTF_8.name());
            } catch (Exception e) {
                android.util.Log.e("Attendance", "Failed to load data", e);
                return null;
            }
        }

        @JavascriptInterface
        public boolean save(String json) {
            if (json == null) return false;
            File tmp = new File(getFilesDir(), FILE_NAME + ".tmp");
            boolean saved;
            try {
                try (FileOutputStream out = new FileOutputStream(tmp)) {
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                    out.getFD().sync();
                }
                saved = tmp.renameTo(dataFile);
                if (!saved) {
                    // Fallback for filesystems where rename over an existing file fails.
                    if (dataFile.exists() && !dataFile.delete()) return false;
                    saved = tmp.renameTo(dataFile);
                }
            } catch (Exception e) {
                android.util.Log.e("Attendance", "Failed to save data", e);
                return false;
            }
            if (saved) {
                runOnUiThread(() -> AttendanceWidgetProvider.updateAll(MainActivity.this));
            }
            return saved;
        }

        @JavascriptInterface
        public void syncNotifications(String enabled, String time, String daysJson) {
            Notifications.sync(MainActivity.this, "true".equals(enabled), time, daysJson);
        }

        @JavascriptInterface
        public boolean notificationsAllowed() {
            if (Build.VERSION.SDK_INT < 33) return true;
            return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT < 33) {
                    evaluateJs("window.__notifyPermission && window.__notifyPermission(true)");
                    return;
                }
                if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED) {
                    evaluateJs("window.__notifyPermission && window.__notifyPermission(true)");
                } else {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
                }
            });
        }

        @JavascriptInterface
        public void exportCsv(String filename, String content) {
            pendingCsv = content == null ? "" : content;
            pendingCsvName = filename;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("text/csv");
                intent.putExtra(Intent.EXTRA_TITLE, filename);
                try {
                    startActivityForResult(intent, REQ_CSV);
                } catch (Exception e) {
                    pendingCsv = null;
                    Toast.makeText(MainActivity.this, "No file picker available", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void pickPhoto() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.setType("image/*");
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(Intent.createChooser(intent, "Choose a timetable photo"), REQ_PHOTO);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "No photo picker available", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void share(String text) {
            runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_SUBJECT, "Attendance backup");
                    send.putExtra(Intent.EXTRA_TEXT, text);
                    startActivity(Intent.createChooser(send, "Share attendance backup"));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "No app available to share", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void toast(String message) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public void finishApp() {
            runOnUiThread(MainActivity.this::finish);
        }
    }
}
