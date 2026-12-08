package br.com.pdvmaster;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import java.net.URI;

public final class MainActivity extends Activity {
    private static final String SERVER_KEY = "server";
    private WebView web;
    private ProgressBar progress;
    private URI server;
    private boolean failed;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);

        LinearLayout toolbar = new LinearLayout(this);
        toolbar.setBackgroundColor(Color.rgb(15, 23, 42));
        toolbar.setPadding(dp(12), dp(4), dp(8), dp(4));
        toolbar.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("PDV Master");
        title.setTextSize(19);
        title.setTextColor(Color.WHITE);
        toolbar.addView(title, new LinearLayout.LayoutParams(0, dp(48), 1));
        title.setGravity(android.view.Gravity.CENTER_VERTICAL);
        Button settings = new Button(this);
        settings.setText("Servidor");
        settings.setOnClickListener(view -> configureServer());
        toolbar.addView(settings);
        layout.addView(toolbar);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setVisibility(View.GONE);
        layout.addView(progress, new LinearLayout.LayoutParams(-1, dp(3)));
        web = new WebView(this);
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(layout);

        WebSettings options = web.getSettings();
        options.setJavaScriptEnabled(true);
        options.setDomStorageEnabled(true);
        options.setAllowFileAccess(false);
        options.setAllowContentAccess(false);
        options.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView view, int value) {
                progress.setProgress(value);
                progress.setVisibility(value < 100 ? View.VISIBLE : View.GONE);
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isServerOrigin(request.getUrl());
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showConnectionError();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse error) {
                if (request.isForMainFrame()) showConnectionError();
            }
        });

        String savedServer = getPreferences(MODE_PRIVATE).getString(SERVER_KEY, "");
        server = parseServer(savedServer);
        if (server == null) configureServer();
        else if (savedState == null || web.restoreState(savedState) == null) openServer();
    }

    private static URI parseServer(String value) {
        try {
            URI address = new URI(value.trim());
            String scheme = address.getScheme();
            boolean usbLoopback = "http".equalsIgnoreCase(scheme) && "localhost".equalsIgnoreCase(address.getHost());
            if ((!usbLoopback && !"https".equalsIgnoreCase(scheme)) || address.getHost() == null
                    || address.getUserInfo() != null || address.getQuery() != null
                    || address.getFragment() != null || address.getPort() > 65535
                    || (!address.getPath().isEmpty() && !"/".equals(address.getPath()))) return null;
            return new URI(usbLoopback ? "http" : "https", null, address.getHost(), address.getPort(), "/", null, null);
        } catch (Exception error) {
            return null;
        }
    }

    private boolean isServerOrigin(Uri url) {
        if (server == null || !server.getScheme().equalsIgnoreCase(url.getScheme())
                || !server.getHost().equalsIgnoreCase(url.getHost()) || url.getUserInfo() != null) return false;
        int defaultPort = "https".equals(server.getScheme()) ? 443 : 80;
        int port = url.getPort() == -1 ? defaultPort : url.getPort();
        return port == (server.getPort() == -1 ? defaultPort : server.getPort());
    }

    private void configureServer() {
        EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setHint("https://pdv.sualoja.com.br");
        if (server != null) address.setText(server.toString());
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("Endereço do servidor")
                .setMessage("Informe o endereço HTTPS do PDV Master. Para acesso por USB, use http://localhost:3000.")
                .setView(address)
                .setNegativeButton("Cancelar", null)
                .setPositiveButton("Conectar", null)
                .create();
        dialog.setOnShowListener(event -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
            URI selected = parseServer(address.getText().toString());
            if (selected == null) {
                address.setError("Use HTTPS ou localhost por USB, sem caminho ou senha.");
                return;
            }
            boolean changed = !selected.equals(server);
            server = selected;
            getPreferences(MODE_PRIVATE).edit().putString(SERVER_KEY, server.toString()).apply();
            dialog.dismiss();
            if (changed) {
                web.stopLoading();
                web.clearHistory();
            }
            openServer();
        }));
        dialog.show();
    }

    private void openServer() {
        if (server == null) return;
        failed = false;
        web.loadUrl(server.toString());
    }

    private void showConnectionError() {
        if (failed || isFinishing()) return;
        failed = true;
        new AlertDialog.Builder(this)
                .setTitle("Servidor indisponível")
                .setMessage("Confira a conexão do celular, o endereço e o certificado do servidor.")
                .setPositiveButton("Tentar novamente", (dialog, which) -> openServer())
                .setNeutralButton("Editar servidor", (dialog, which) -> configureServer())
                .setNegativeButton("Fechar", null)
                .show();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        web.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override public void onBackPressed() {
        int index = web.copyBackForwardList().getCurrentIndex();
        if (index > 0 && isServerOrigin(Uri.parse(web.copyBackForwardList().getItemAtIndex(index - 1).getUrl()))) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
