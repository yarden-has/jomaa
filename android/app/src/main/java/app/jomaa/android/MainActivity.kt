package app.jomaa.android

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : AppCompatActivity() {

  companion object {
    private const val DASHBOARD_URL = "${HostAllowlist.APP_ASSETS_ORIGIN}/web/index.html"
    private const val DARK_BG_COLOR = 0xFF0E1014.toInt()
    private const val HEADER_BAR_COLOR = 0xFF161920.toInt()
    private const val LIGHT_PAGE_COLOR = 0xFFECEDF0.toInt()

    private const val STATE_PENDING_AUTH_ID = "pending_auth_request_id"
    private const val PREFS_NAME = "jomaa_auth_handoff"
    private const val KEY_HAS_PENDING = "has_pending"
    private const val KEY_COOKIES_JSON = "cookies_json"
    private const val KEY_USER_LABEL = "user_label"
    private const val KEY_COOKIES_CLEARED = "cookies_cleared"
    private const val KEY_SESSKEY = "sesskey"
  }

  private data class PendingAuthHandoff(
    val cookiesJson: String,
    val userLabel: String,
    val cookiesCleared: Boolean,
    val sesskey: String
  )

  private lateinit var rootContainer: LinearLayout
  private lateinit var statusBarSpacer: View
  private lateinit var webView: WebView
  private var bridge: NativeHttpBridge? = null
  private var webViewInitialized = false
  private var pendingAuthRequestId: String? = null

  private val authLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    val reqId = pendingAuthRequestId
    pendingAuthRequestId = null

    if (result.resultCode == RESULT_OK) {
      val cookiesJson = result.data?.getStringExtra(AuthActivity.EXTRA_COOKIES_JSON) ?: "[]"
      val userLabel = result.data?.getStringExtra(AuthActivity.EXTRA_USER_LABEL) ?: ""
      val cookiesCleared = result.data?.getBooleanExtra(AuthActivity.EXTRA_COOKIES_CLEARED, false) ?: false
      val sesskey = result.data?.getStringExtra(AuthActivity.EXTRA_SESSKEY) ?: ""

      val activeBridge = bridge
      if (reqId != null && activeBridge != null && activeBridge.hasActiveProxy()) {
        activeBridge.deliverAuthResult(
          id = reqId,
          status = "success",
          cookiesJson = cookiesJson,
          userLabel = userLabel,
          cookiesCleared = cookiesCleared,
          sesskey = sesskey
        )
      } else {
        savePendingAuthHandoff(cookiesJson, userLabel, cookiesCleared, sesskey)
      }
    } else if (reqId != null) {
      bridge?.deliverAuthResult(id = reqId, status = "cancelled")
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    pendingAuthRequestId = savedInstanceState?.getString(STATE_PENDING_AUTH_ID)

    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      renderUnsupportedWebViewFallback()
      return
    }

    rootContainer = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setBackgroundColor(DARK_BG_COLOR)
    }
    statusBarSpacer = View(this).apply {
      setBackgroundColor(DARK_BG_COLOR)
    }
    webView = WebView(this).apply {
      setBackgroundColor(DARK_BG_COLOR)
    }
    webViewInitialized = true

    rootContainer.addView(
      statusBarSpacer,
      LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0)
    )
    rootContainer.addView(
      webView,
      LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f)
    )
    setContentView(rootContainer)

    ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      statusBarSpacer.layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        bars.top
      )
      view.setPadding(bars.left, 0, bars.right, bars.bottom)
      insets
    }
    applySystemBarsTheme("dark")

    val assetLoader = WebViewAssetLoader.Builder()
      .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
      .build()

    val createdBridge = NativeHttpBridge(
      onOpenAuth = { requestId, clearCookies ->
        runOnUiThread {
          if (pendingAuthRequestId != null) {
            bridge?.deliverAuthResult(id = requestId, status = "cancelled")
            return@runOnUiThread
          }
          pendingAuthRequestId = requestId
          val intent = Intent(this, AuthActivity::class.java)
            .putExtra(AuthActivity.EXTRA_CLEAR_COOKIES, clearCookies)
          authLauncher.launch(intent)
        }
      },
      onConsumePendingAuth = { requestId ->
        runOnUiThread {
          val pending = consumePendingAuthHandoff()
          if (pending != null) {
            bridge?.deliverAuthResult(
              id = requestId,
              status = "success",
              cookiesJson = pending.cookiesJson,
              userLabel = pending.userLabel,
              cookiesCleared = pending.cookiesCleared,
              sesskey = pending.sesskey
            )
          } else {
            bridge?.deliverAuthResult(id = requestId, status = "none")
          }
        }
      },
      onSetTheme = { theme ->
        runOnUiThread {
          applySystemBarsTheme(theme)
        }
      }
    )
    bridge = createdBridge

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      setSupportMultipleWindows(false)
    }

    WebViewCompat.addWebMessageListener(
      webView,
      "JomaaNative",
      setOf(HostAllowlist.APP_ASSETS_ORIGIN),
      createdBridge
    )

    webView.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest
      ): WebResourceResponse? {
        return assetLoader.shouldInterceptRequest(request.url)
      }

      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        if (uri.scheme.equals("https", ignoreCase = true) && uri.host == HostAllowlist.APP_ASSETS_HOST) {
          return false
        }
        if (HostAllowlist.isSafeExternalBrowserUrl(uri.toString())) {
          try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
          } catch (_: ActivityNotFoundException) {
            // No browser installed to handle link
          }
        }
        return true
      }
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          webView.evaluateJavascript(
            "Boolean(window.__handleAndroidBack && window.__handleAndroidBack())"
          ) { result ->
            if (result != "true") {
              finish()
            }
          }
        }
      }
    )

    webView.loadUrl(DASHBOARD_URL)
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    if (pendingAuthRequestId != null) {
      outState.putString(STATE_PENDING_AUTH_ID, pendingAuthRequestId)
    }
  }

  private fun renderUnsupportedWebViewFallback() {
    val msg = TextView(this).apply {
      text = getString(R.string.webview_update_required)
      setTextColor(Color.parseColor("#F2F2F2"))
      setBackgroundColor(DARK_BG_COLOR)
      textSize = 16f
      gravity = Gravity.CENTER
      layoutDirection = View.LAYOUT_DIRECTION_RTL
      setPadding(64, 64, 64, 64)
    }
    setContentView(msg)
  }

  private fun savePendingAuthHandoff(
    cookiesJson: String,
    userLabel: String,
    cookiesCleared: Boolean,
    sesskey: String
  ) {
    getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
      .putBoolean(KEY_HAS_PENDING, true)
      .putString(KEY_COOKIES_JSON, cookiesJson)
      .putString(KEY_USER_LABEL, userLabel)
      .putBoolean(KEY_COOKIES_CLEARED, cookiesCleared)
      .putString(KEY_SESSKEY, sesskey)
      .apply()
  }

  private fun consumePendingAuthHandoff(): PendingAuthHandoff? {
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if (!prefs.getBoolean(KEY_HAS_PENDING, false)) return null
    val cookiesJson = prefs.getString(KEY_COOKIES_JSON, "[]") ?: "[]"
    val userLabel = prefs.getString(KEY_USER_LABEL, "") ?: ""
    val cookiesCleared = prefs.getBoolean(KEY_COOKIES_CLEARED, false)
    val sesskey = prefs.getString(KEY_SESSKEY, "") ?: ""
    prefs.edit().clear().apply()
    return PendingAuthHandoff(cookiesJson, userLabel, cookiesCleared, sesskey)
  }

  private fun applySystemBarsTheme(theme: String) {
    val isLight = theme == "light"
    statusBarSpacer.setBackgroundColor(if (isLight) HEADER_BAR_COLOR else DARK_BG_COLOR)
    rootContainer.setBackgroundColor(if (isLight) LIGHT_PAGE_COLOR else DARK_BG_COLOR)
    webView.setBackgroundColor(if (isLight) LIGHT_PAGE_COLOR else DARK_BG_COLOR)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = isLight
    }
  }

  override fun onDestroy() {
    bridge?.shutdown()
    if (webViewInitialized) {
      webView.stopLoading()
      webView.destroy()
    }
    super.onDestroy()
  }
}
