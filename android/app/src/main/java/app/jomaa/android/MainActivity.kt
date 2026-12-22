package app.jomaa.android

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat

class MainActivity : AppCompatActivity() {

  companion object {
    private const val DASHBOARD_URL = "${HostAllowlist.APP_ASSETS_ORIGIN}/web/index.html"
    private const val DARK_BG_COLOR = 0xFF0E1014.toInt()
    private const val LIGHT_HEADER_COLOR = 0xFF161920.toInt()
  }

  private lateinit var rootContainer: FrameLayout
  private lateinit var webView: WebView
  private lateinit var bridge: NativeHttpBridge

  private var pendingAuthRequestId: String? = null

  private val authLauncher = registerForActivityResult(
    ActivityResultContracts.StartActivityForResult()
  ) { result ->
    val reqId = pendingAuthRequestId ?: return@registerForActivityResult
    pendingAuthRequestId = null
    if (result.resultCode == RESULT_OK) {
      val cookiesJson = result.data?.getStringExtra(AuthActivity.EXTRA_COOKIES_JSON)
      val userLabel = result.data?.getStringExtra(AuthActivity.EXTRA_USER_LABEL) ?: ""
      bridge.deliverAuthResult(
        id = reqId,
        status = "success",
        cookiesJson = cookiesJson,
        userLabel = userLabel
      )
    } else {
      bridge.deliverAuthResult(id = reqId, status = "cancelled")
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()

    rootContainer = FrameLayout(this).apply {
      setBackgroundColor(DARK_BG_COLOR)
    }
    webView = WebView(this).apply {
      setBackgroundColor(DARK_BG_COLOR)
    }
    rootContainer.addView(
      webView,
      FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT
      )
    )
    setContentView(rootContainer)

    ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    applySystemBarsTheme("dark")

    val assetLoader = WebViewAssetLoader.Builder()
      .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
      .build()

    bridge = NativeHttpBridge(
      onOpenAuth = { requestId, clearCookies ->
        runOnUiThread {
          pendingAuthRequestId = requestId
          val intent = Intent(this, AuthActivity::class.java)
            .putExtra(AuthActivity.EXTRA_CLEAR_COOKIES, clearCookies)
          authLauncher.launch(intent)
        }
      },
      onSetTheme = { theme ->
        runOnUiThread {
          applySystemBarsTheme(theme)
        }
      }
    )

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
      bridge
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
        if (uri.host == HostAllowlist.APP_ASSETS_HOST) {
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

  private fun applySystemBarsTheme(theme: String) {
    val isLight = theme == "light"
    rootContainer.setBackgroundColor(if (isLight) LIGHT_HEADER_COLOR else DARK_BG_COLOR)
    webView.setBackgroundColor(if (isLight) Color.parseColor("#ECEDF0") else DARK_BG_COLOR)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = isLight
    }
  }

  override fun onDestroy() {
    webView.stopLoading()
    webView.destroy()
    super.onDestroy()
  }
}
