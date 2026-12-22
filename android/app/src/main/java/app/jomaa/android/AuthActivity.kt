package app.jomaa.android

import android.annotation.SuppressLint
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class AuthActivity : AppCompatActivity() {

  companion object {
    const val EXTRA_CLEAR_COOKIES = "clear_cookies"
    const val EXTRA_COOKIES_JSON = "cookies_json"
    const val EXTRA_USER_LABEL = "user_label"

    private const val MOODLE_BASE_URL = "https://moodle26.technion.ac.il"
    private const val OIDC_LOGIN_URL = "$MOODLE_BASE_URL/auth/oidc/?source=loginpage"
  }

  private lateinit var webView: WebView
  private lateinit var progressBar: ProgressBar
  private val completed = AtomicBoolean(false)

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContentView(R.layout.activity_auth)

    val rootView = findViewById<View>(R.id.authRoot)
    ViewCompat.setOnApplyWindowInsetsListener(rootView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
      view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      insets
    }
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
    }

    progressBar = findViewById(R.id.authProgressBar)
    webView = findViewById(R.id.authWebView)

    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(webView, true)

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      userAgentString = userAgentString.replace("; wv", "")
    }

    webView.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView?, newProgress: Int) {
        progressBar.progress = newProgress
        progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
      }
    }

    webView.webViewClient = object : WebViewClient() {
      override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        if (url == null || completed.get()) return
        if (
          url.startsWith(MOODLE_BASE_URL) &&
          !url.contains("/login/") &&
          !url.contains("/auth/oidc/")
        ) {
          verifyMoodleSessionAndFinish(view)
        }
      }
    }

    findViewById<Button>(R.id.authCancelBtn).setOnClickListener {
      setResult(RESULT_CANCELED)
      finish()
    }

    findViewById<Button>(R.id.authSwitchAccountBtn).setOnClickListener {
      cookieManager.removeAllCookies {
        cookieManager.flush()
        webView.loadUrl(OIDC_LOGIN_URL)
      }
    }

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          if (webView.canGoBack()) {
            webView.goBack()
          } else {
            setResult(RESULT_CANCELED)
            finish()
          }
        }
      }
    )

    val clearCookies = intent.getBooleanExtra(EXTRA_CLEAR_COOKIES, false)
    if (clearCookies) {
      cookieManager.removeAllCookies {
        cookieManager.flush()
        webView.loadUrl(OIDC_LOGIN_URL)
      }
    } else {
      webView.loadUrl(OIDC_LOGIN_URL)
    }
  }

  private fun verifyMoodleSessionAndFinish(view: WebView) {
    val probeScript = """
      (function() {
        try {
          var loggedOut = document.body && document.body.classList && document.body.classList.contains('notloggedin');
          var hasSesskey = Boolean(window.M && window.M.cfg && window.M.cfg.sesskey);
          var labelEl = document.querySelector('.usertext, [data-userfullname]');
          var label = '';
          if (labelEl) {
            label = (labelEl.getAttribute('data-userfullname') || labelEl.textContent || '').trim();
          }
          return JSON.stringify({ ok: Boolean(hasSesskey && !loggedOut), userLabel: label });
        } catch (e) {
          return JSON.stringify({ ok: false, userLabel: '' });
        }
      })();
    """.trimIndent()

    view.evaluateJavascript(probeScript) { rawResult ->
      if (completed.get() || rawResult.isNullOrBlank() || rawResult == "null") return@evaluateJavascript
      val parsed = try {
        val unwrapped = JSONObject("{\"v\":$rawResult}").getString("v")
        JSONObject(unwrapped)
      } catch (_: Exception) {
        return@evaluateJavascript
      }
      if (!parsed.optBoolean("ok", false)) return@evaluateJavascript
      if (!completed.compareAndSet(false, true)) return@evaluateJavascript

      val cm = CookieManager.getInstance()
      cm.flush()
      val cookies = CookieExtractor.extractAll(cookieProvider = { targetUrl -> cm.getCookie(targetUrl) })
      val resultIntent = Intent()
        .putExtra(EXTRA_COOKIES_JSON, CookieExtractor.toJsonArray(cookies).toString())
        .putExtra(EXTRA_USER_LABEL, parsed.optString("userLabel", ""))
      setResult(RESULT_OK, resultIntent)
      finish()
    }
  }

  override fun onDestroy() {
    webView.stopLoading()
    webView.destroy()
    super.onDestroy()
  }
}
