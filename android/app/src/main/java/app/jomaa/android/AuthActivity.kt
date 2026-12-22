package app.jomaa.android

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.ProgressBar
import android.widget.TextView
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
    const val EXTRA_COOKIES_CLEARED = "cookies_cleared"

    private const val MOODLE_BASE_URL = "https://moodle26.technion.ac.il"
    private const val OIDC_LOGIN_URL = "$MOODLE_BASE_URL/auth/oidc/?source=loginpage"
    private val EXTERNAL_AUTH_SCHEMES = setOf("msauth", "msauthv2", "fido", "intent")
  }

  private lateinit var webView: WebView
  private lateinit var progressBar: ProgressBar
  private lateinit var errorOverlay: View
  private lateinit var errorText: TextView
  private val completed = AtomicBoolean(false)
  private var didClearCookies = false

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
    errorOverlay = findViewById(R.id.authErrorOverlay)
    errorText = findViewById(R.id.authErrorText)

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
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url
        val scheme = uri.scheme?.lowercase() ?: return true
        if (scheme == "https" || scheme == "http") {
          return false
        }
        if (scheme in EXTERNAL_AUTH_SCHEMES) {
          try {
            val intent = if (scheme == "intent") {
              Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
            } else {
              Intent(Intent.ACTION_VIEW, uri)
            }
            startActivity(intent)
          } catch (_: ActivityNotFoundException) {
            // Authenticator / handler app not installed
          } catch (_: Exception) {
            // Ignore malformed external URI
          }
        }
        return true
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError
      ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
          showErrorOverlay(getString(R.string.auth_offline_error))
        }
      }

      override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        if (url == null || completed.get()) return
        if (HostAllowlist.isMoodleAuthenticatedLandingUrl(url)) {
          verifyMoodleSessionAndFinish(view)
        }
      }
    }

    findViewById<Button>(R.id.authCancelBtn).setOnClickListener {
      setResult(RESULT_CANCELED)
      finish()
    }

    findViewById<Button>(R.id.authSwitchAccountBtn).setOnClickListener {
      didClearCookies = true
      hideErrorOverlay()
      cookieManager.removeAllCookies {
        cookieManager.flush()
        if (!isDestroyed && !isFinishing) {
          webView.loadUrl(OIDC_LOGIN_URL)
        }
      }
    }

    findViewById<Button>(R.id.authRetryBtn).setOnClickListener {
      hideErrorOverlay()
      webView.loadUrl(OIDC_LOGIN_URL)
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
      didClearCookies = true
      cookieManager.removeAllCookies {
        cookieManager.flush()
        if (!isDestroyed && !isFinishing) {
          webView.loadUrl(OIDC_LOGIN_URL)
        }
      }
    } else {
      webView.loadUrl(OIDC_LOGIN_URL)
    }
  }

  private fun showErrorOverlay(message: String) {
    errorText.text = message
    errorOverlay.visibility = View.VISIBLE
  }

  private fun hideErrorOverlay() {
    errorOverlay.visibility = View.GONE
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
        .putExtra(EXTRA_COOKIES_CLEARED, didClearCookies)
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
