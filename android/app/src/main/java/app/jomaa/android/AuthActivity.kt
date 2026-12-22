package app.jomaa.android

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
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
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

class AuthActivity : AppCompatActivity() {

  companion object {
    const val EXTRA_CLEAR_COOKIES = "clear_cookies"
    const val EXTRA_COOKIES_JSON = "cookies_json"
    const val EXTRA_USER_LABEL = "user_label"
    const val EXTRA_COOKIES_CLEARED = "cookies_cleared"
    const val EXTRA_SESSKEY = "sesskey"

    private const val MOODLE_BASE_URL = "https://moodle26.technion.ac.il"
    private const val OIDC_LOGIN_URL = "$MOODLE_BASE_URL/auth/oidc/?source=loginpage"
    private val EXTERNAL_AUTH_SCHEMES = setOf("msauth", "msauthv2", "fido", "intent")
    private const val SESSKEY_POLL_INTERVAL_MS = 150L
    private const val SESSKEY_POLL_MAX_ATTEMPTS = 40
  }

  private lateinit var webView: WebView
  private lateinit var progressBar: ProgressBar
  private lateinit var errorOverlay: View
  private lateinit var errorText: TextView
  private lateinit var completingOverlay: View
  private val completed = AtomicBoolean(false)
  private val handler = Handler(Looper.getMainLooper())
  private var didClearCookies = false
  private var pollRunnable: Runnable? = null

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
    completingOverlay = findViewById(R.id.authCompletingOverlay)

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
      override fun shouldInterceptRequest(
        view: WebView,
        request: WebResourceRequest
      ): WebResourceResponse? {
        if (HostAllowlist.isSkippableMoodleAuthAssetUrl(request.url.toString())) {
          return WebResourceResponse(
            "text/plain",
            "utf-8",
            204,
            "No Content",
            emptyMap(),
            ByteArrayInputStream(ByteArray(0))
          )
        }
        return super.shouldInterceptRequest(view, request)
      }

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

      override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        if (url == null || completed.get()) return
        if (HostAllowlist.isMoodleAuthenticatedLandingUrl(url)) {
          completingOverlay.visibility = View.VISIBLE
          startSesskeyPolling(view)
        } else {
          stopSesskeyPolling()
          completingOverlay.visibility = View.GONE
        }
      }

      override fun onPageCommitVisible(view: WebView, url: String?) {
        super.onPageCommitVisible(view, url)
        if (url == null || completed.get()) return
        if (HostAllowlist.isMoodleAuthenticatedLandingUrl(url)) {
          verifyMoodleSessionAndFinish(view)
        }
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError
      ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
          stopSesskeyPolling()
          completingOverlay.visibility = View.GONE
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
      stopSesskeyPolling()
      completingOverlay.visibility = View.GONE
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

  private fun startSesskeyPolling(view: WebView) {
    stopSesskeyPolling()
    var attempts = 0
    val runnable = object : Runnable {
      override fun run() {
        if (completed.get() || isDestroyed || isFinishing) return
        attempts += 1
        verifyMoodleSessionAndFinish(view)
        if (attempts < SESSKEY_POLL_MAX_ATTEMPTS && !completed.get()) {
          handler.postDelayed(this, SESSKEY_POLL_INTERVAL_MS)
        }
      }
    }
    pollRunnable = runnable
    handler.postDelayed(runnable, SESSKEY_POLL_INTERVAL_MS)
  }

  private fun stopSesskeyPolling() {
    pollRunnable?.let { handler.removeCallbacks(it) }
    pollRunnable = null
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
          var sesskey = (window.M && window.M.cfg && window.M.cfg.sesskey) ? String(window.M.cfg.sesskey) : '';
          var labelEl = document.querySelector('.usertext, [data-userfullname]');
          var label = '';
          if (labelEl) {
            label = (labelEl.getAttribute('data-userfullname') || labelEl.textContent || '').trim();
          }
          return JSON.stringify({ ok: Boolean(sesskey && !loggedOut), userLabel: label, sesskey: sesskey });
        } catch (e) {
          return JSON.stringify({ ok: false, userLabel: '', sesskey: '' });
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

      stopSesskeyPolling()
      view.stopLoading()
      val cm = CookieManager.getInstance()
      cm.flush()
      val cookies = CookieExtractor.extractAll(cookieProvider = { targetUrl -> cm.getCookie(targetUrl) })
      val resultIntent = Intent()
        .putExtra(EXTRA_COOKIES_JSON, CookieExtractor.toJsonArray(cookies).toString())
        .putExtra(EXTRA_USER_LABEL, parsed.optString("userLabel", ""))
        .putExtra(EXTRA_COOKIES_CLEARED, didClearCookies)
        .putExtra(EXTRA_SESSKEY, parsed.optString("sesskey", ""))
      setResult(RESULT_OK, resultIntent)
      finish()
    }
  }

  override fun onDestroy() {
    stopSesskeyPolling()
    webView.stopLoading()
    webView.destroy()
    super.onDestroy()
  }
}
