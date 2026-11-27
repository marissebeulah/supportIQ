package app.supportiq;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import java.net.URI;
import java.util.HashSet;
import java.util.Set;

/**
 * SupportIQ for Android: a thin, native shell around the SupportIQ web portal.
 * The portal does the work; this class only remembers which server to open,
 * hands file pickers, downloads, camera and microphone through to it, and
 * tolerates the self-signed certificate a LAN server usually has.
 */
public class MainActivity extends Activity {

    private static final String PREFS = "supportiq";
    private static final String KEY_SERVER = "server";
    private static final int REQ_FILE = 1001;
    private static final int REQ_MEDIA = 1002;

    private WebView web;
    private ProgressBar progress;
    private String server;
    private ValueCallback<Uri[]> pendingFile;
    private PermissionRequest pendingMedia;
    private final Set<String> trustedHosts = new HashSet<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getActionBar() != null) {
            getActionBar().setTitle("SupportIQ");
        }

        server = getPreferences().getString(KEY_SERVER, null);
        if (server == null || server.isEmpty()) {
            showSetup();
            return;
        }

        showPortal();
    }

    private SharedPreferences getPreferences() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    /* ------------------------------------------------------------------ */
    /* Setup screen                                                        */
    /* ------------------------------------------------------------------ */

    private void showSetup() {
        int pad = dp(24);

        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        layout.setPadding(pad, pad, pad, pad);
        layout.setBackgroundColor(Color.parseColor("#f3f0e8"));

        TextView title = new TextView(this);
        title.setText("SupportIQ");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        title.setTextColor(Color.parseColor("#101828"));
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        layout.addView(title);

        TextView blurb = new TextView(this);
        blurb.setText("Connect to your IT team's SupportIQ server, for example https://192.168.1.10:5173");
        blurb.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        blurb.setTextColor(Color.parseColor("#475467"));
        blurb.setPadding(0, dp(8), 0, dp(24));
        layout.addView(blurb);

        final EditText input = new EditText(this);
        input.setHint("https://192.168.1.10:5173");
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setTextColor(Color.parseColor("#101828"));
        if (server != null) input.setText(server);
        layout.addView(input, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button connect = new Button(this);
        connect.setText("Connect");
        connect.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                String normalized = normalizeServer(input.getText().toString());
                if (normalized == null) {
                    Toast.makeText(MainActivity.this,
                            "Enter the address of your SupportIQ server.", Toast.LENGTH_LONG).show();
                    return;
                }
                saveServer(normalized);
                showPortal();
            }
        });
        LinearLayout.LayoutParams connectParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        connectParams.topMargin = dp(16);
        layout.addView(connect, connectParams);

        setContentView(layout);
    }

    /** Turns "192.168.1.10:5173", "support.example.com" or a full URL into a URL. */
    private static String normalizeServer(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty()) return null;
        if (!value.contains("://")) value = "https://" + value;
        try {
            URI uri = new URI(value);
            if (uri.getHost() == null || uri.getHost().isEmpty()) return null;
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            if (!scheme.equals("http") && !scheme.equals("https")) return null;
            while (value.endsWith("/")) value = value.substring(0, value.length() - 1);
            return value;
        } catch (Exception invalid) {
            return null;
        }
    }

    private void saveServer(String value) {
        server = value;
        getPreferences().edit().putString(KEY_SERVER, value).apply();
    }

    /* ------------------------------------------------------------------ */
    /* Portal                                                              */
    /* ------------------------------------------------------------------ */

    private void showPortal() {
        FrameLayout root = new FrameLayout(this);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#f3f0e8"));
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        FrameLayout.LayoutParams progressParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(3));
        progressParams.gravity = Gravity.TOP;
        root.addView(progress, progressParams);

        configureWebView();
        web.loadUrl(server + "/");
        setContentView(root);
    }

    private void configureWebView() {
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setUserAgentString(settings.getUserAgentString() + " SupportIQAndroid/1.0");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return openSpecialScheme(request.getUrl());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return openSpecialScheme(Uri.parse(url));
            }

            @Override
            public void onReceivedSslError(WebView view, final SslErrorHandler handler, SslError error) {
                String host = error.getUrl() == null ? "" : Uri.parse(error.getUrl()).getHost();
                if (host != null && trustedHosts.contains(host)) {
                    handler.proceed();
                    return;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("Untrusted certificate")
                        .setMessage("The server at " + host + " presented a certificate Android does not trust. "
                                + "This is normal for a SupportIQ server on your local network. Continue only if "
                                + "you trust this address.")
                        .setPositiveButton("Continue", (dialog, which) -> {
                            if (host != null) trustedHosts.add(host);
                            handler.proceed();
                        })
                        .setNegativeButton("Cancel", (dialog, which) -> handler.cancel())
                        .setOnCancelListener(dialog -> handler.cancel())
                        .show();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (progress == null) return;
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleMediaPermission(request));
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (pendingFile != null) pendingFile.onReceiveValue(null);
                pendingFile = callback;
                Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                pick.addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(pick, "Choose a file"), REQ_FILE);
                } catch (Exception missing) {
                    pendingFile = null;
                    return false;
                }
                return true;
            }
        });

        web.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimeType, long contentLength) {
                String name = URLUtil.guessFileName(url, contentDisposition, mimeType);
                DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                request.setMimeType(mimeType);
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null) request.addRequestHeader("Cookie", cookie);
                request.addRequestHeader("User-Agent", userAgent);
                request.setTitle(name);
                request.setNotificationVisibility(
                        DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                DownloadManager manager =
                        (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                if (manager == null) return;
                manager.enqueue(request);
                Toast.makeText(MainActivity.this, "Downloading " + name, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /** mailto:, tel: and friends belong to other apps; normal links stay in the portal. */
    private boolean openSpecialScheme(Uri uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
        if (scheme.equals("http") || scheme.equals("https") || scheme.equals("about")
                || scheme.equals("blob") || scheme.equals("data")) {
            return false;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception noApp) {
            Toast.makeText(this, "No app can open that link.", Toast.LENGTH_SHORT).show();
        }
        return true;
    }

    private void handleMediaPermission(PermissionRequest request) {
        String[] wanted = request.getResources();
        boolean needsAudio = false;
        boolean needsVideo = false;
        for (String resource : wanted) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) needsAudio = true;
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) needsVideo = true;
        }

        java.util.ArrayList<String> missing = new java.util.ArrayList<>();
        if (needsAudio && checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.RECORD_AUDIO);
        }
        if (needsVideo && checkSelfPermission(Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            missing.add(Manifest.permission.CAMERA);
        }

        if (!missing.isEmpty()) {
            pendingMedia = request;
            requestPermissions(missing.toArray(new String[0]), REQ_MEDIA);
            return;
        }
        request.grant(wanted);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQ_MEDIA) {
            if (pendingMedia != null) {
                boolean granted = true;
                for (int result : results) {
                    if (result != PackageManager.PERMISSION_GRANTED) granted = false;
                }
                if (granted) pendingMedia.grant(pendingMedia.getResources());
                else pendingMedia.deny();
                pendingMedia = null;
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, results);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (pendingFile != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    }
                }
                pendingFile.onReceiveValue(results);
                pendingFile = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /* ------------------------------------------------------------------ */
    /* Menu, back, lifecycle                                               */
    /* ------------------------------------------------------------------ */

    @Override
    public boolean onCreateOptionsMenu(Menu menu) {
        menu.add(0, 1, 0, "Server address");
        menu.add(0, 2, 1, "Reload");
        menu.add(0, 3, 2, "Open in browser");
        return true;
    }

    @Override
    public boolean onOptionsItemSelected(MenuItem item) {
        switch (item.getItemId()) {
            case 1:
                askForServer();
                return true;
            case 2:
                if (web != null) web.reload();
                return true;
            case 3:
                if (server != null) {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(server + "/")));
                }
                return true;
            default:
                return super.onOptionsItemSelected(item);
        }
    }

    private void askForServer() {
        if (web == null) {
            showSetup();
            return;
        }
        final EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(server);
        new AlertDialog.Builder(this)
                .setTitle("Server address")
                .setView(input)
                .setPositiveButton("Save", (dialog, which) -> {
                    String normalized = normalizeServer(input.getText().toString());
                    if (normalized == null) {
                        Toast.makeText(this, "That does not look like a server address.",
                                Toast.LENGTH_LONG).show();
                        return;
                    }
                    saveServer(normalized);
                    trustedHosts.clear();
                    web.loadUrl(normalized + "/");
                })
                .setNegativeButton("Cancel", null)
                .show();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (web != null) web.saveState(outState);
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
