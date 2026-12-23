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
    const val EXTRA_PROVIDER = "provider"
    const val EXTRA_CLEAR_COOKIES = "clear_cookies"
    const val EXTRA_EMAIL_HINT = "email_hint"
    const val EXTRA_COOKIES_JSON = "cookies_json"
    const val EXTRA_USER_LABEL = "user_label"
    const val EXTRA_USER_EMAIL = "user_email"
    const val EXTRA_COOKIES_CLEARED = "cookies_cleared"
    const val EXTRA_SESSKEY = "sesskey"

    const val PROVIDER_MOODLE = "moodle"
    const val PROVIDER_GRADESCOPE = "gradescope"

    private const val MOODLE_BASE_URL = "https://moodle26.technion.ac.il"
    private const val OIDC_LOGIN_URL = "$MOODLE_BASE_URL/auth/oidc/?source=loginpage"
    private const val GRADESCOPE_LOGIN_URL = "https://www.gradescope.com/login"
    private const val GRADESCOPE_LOGOUT_URL = "https://www.gradescope.com/logout"
    private val EXTERNAL_AUTH_SCHEMES = setOf("msauth", "msauthv2", "fido", "intent")
    private const val POLL_INTERVAL_MS = 150L
    private const val POLL_MAX_ATTEMPTS = 40
  }

  private lateinit var webView: WebView
  private lateinit var progressBar: ProgressBar
  private lateinit var errorOverlay: View
  private lateinit var errorText: TextView
  private lateinit var completingOverlay: View
  private lateinit var completingText: TextView
  private lateinit var titleText: TextView

  private val completed = AtomicBoolean(false)
  private val handler = Handler(Looper.getMainLooper())
  private var provider: String = PROVIDER_MOODLE
  private var didClearCookies = false
  private var capturedEmail = ""
  private var prefilledGradescopeEmail = false
  private var pollRunnable: Runnable? = null

  private val startUrl: String
    get() = if (provider == PROVIDER_GRADESCOPE) GRADESCOPE_LOGIN_URL else OIDC_LOGIN_URL

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge()
    setContentView(R.layout.activity_auth)

    provider = if (intent.getStringExtra(EXTRA_PROVIDER) == PROVIDER_GRADESCOPE) {
      PROVIDER_GRADESCOPE
    } else {
      PROVIDER_MOODLE
    }
    capturedEmail = (intent.getStringExtra(EXTRA_EMAIL_HINT) ?: "").trim()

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
    completingText = findViewById(R.id.authCompletingText)
    titleText = findViewById(R.id.authTitleText)

    if (provider == PROVIDER_GRADESCOPE) {
      titleText.setText(R.string.auth_title_gradescope)
      completingText.setText(R.string.auth_completing_gradescope)
    } else {
      titleText.setText(R.string.auth_title)
      completingText.setText(R.string.auth_completing)
    }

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
        if (provider == PROVIDER_MOODLE && HostAllowlist.isSkippableMoodleAuthAssetUrl(request.url.toString())) {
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
          if (provider == PROVIDER_MOODLE && !didClearCookies) {
            val hinted = HostAllowlist.applyMicrosoftLoginHintUrl(uri.toString(), capturedEmail)
            if (hinted != null) {
              view.loadUrl(hinted)
              return true
            }
          }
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
        if (isAuthenticatedLandingUrl(url)) {
          completingOverlay.visibility = View.VISIBLE
          startSessionPolling(view)
        } else {
          stopSessionPolling()
          completingOverlay.visibility = View.GONE
        }
      }

      override fun onPageCommitVisible(view: WebView, url: String?) {
        super.onPageCommitVisible(view, url)
        if (url == null || completed.get()) return
        if (provider == PROVIDER_MOODLE && url.contains("login.microsoftonline.com", ignoreCase = true)) {
          captureMicrosoftEmailFromDom(view)
        }
        if (isAuthenticatedLandingUrl(url)) {
          verifySessionAndFinish(view)
        }
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError
      ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
          stopSessionPolling()
          completingOverlay.visibility = View.GONE
          showErrorOverlay(
            getString(
              if (provider == PROVIDER_GRADESCOPE) R.string.auth_offline_error_gradescope
              else R.string.auth_offline_error
            )
          )
        }
      }

      override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        if (url == null || completed.get()) return
        if (provider == PROVIDER_MOODLE && url.contains("login.microsoftonline.com", ignoreCase = true)) {
          captureMicrosoftEmailFromDom(view)
        }
        if (provider == PROVIDER_GRADESCOPE && url.contains("/login", ignoreCase = true) && !prefilledGradescopeEmail) {
          prefillGradescopeLoginForm(view)
        }
        if (isAuthenticatedLandingUrl(url)) {
          verifySessionAndFinish(view)
        }
      }
    }

    findViewById<Button>(R.id.authCancelBtn).setOnClickListener {
      setResult(RESULT_CANCELED)
      finish()
    }

    findViewById<Button>(R.id.authSwitchAccountBtn).setOnClickListener {
      didClearCookies = true
      stopSessionPolling()
      completingOverlay.visibility = View.GONE
      hideErrorOverlay()
      if (provider == PROVIDER_GRADESCOPE) {
        // Clear only Gradescope cookies by logging out rather than wiping Moodle/Microsoft cookies
        prefilledGradescopeEmail = false
        clearGradescopeCookiesOnly(cookieManager)
        webView.loadUrl(GRADESCOPE_LOGIN_URL)
      } else {
        capturedEmail = ""
        cookieManager.removeAllCookies {
          cookieManager.flush()
          if (!isDestroyed && !isFinishing) {
            webView.loadUrl(OIDC_LOGIN_URL)
          }
        }
      }
    }

    findViewById<Button>(R.id.authRetryBtn).setOnClickListener {
      hideErrorOverlay()
      webView.loadUrl(startUrl)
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
      if (provider == PROVIDER_GRADESCOPE) {
        clearGradescopeCookiesOnly(cookieManager)
        webView.loadUrl(GRADESCOPE_LOGIN_URL)
      } else {
        capturedEmail = ""
        cookieManager.removeAllCookies {
          cookieManager.flush()
          if (!isDestroyed && !isFinishing) {
            webView.loadUrl(OIDC_LOGIN_URL)
          }
        }
      }
    } else {
      webView.loadUrl(startUrl)
    }
  }

  private fun isAuthenticatedLandingUrl(url: String): Boolean {
    return if (provider == PROVIDER_GRADESCOPE) {
      HostAllowlist.isGradescopeAuthenticatedDashboardUrl(url)
    } else {
      HostAllowlist.isMoodleAuthenticatedLandingUrl(url)
    }
  }

  private fun clearGradescopeCookiesOnly(cookieManager: CookieManager) {
    val domains = listOf("https://gradescope.com/", "https://www.gradescope.com/")
    for (url in domains) {
      val raw = cookieManager.getCookie(url) ?: continue
      for (part in raw.split(";")) {
        val name = part.trim().substringBefore("=").trim()
        if (name.isNotEmpty()) {
          cookieManager.setCookie(url, "$name=; Max-Age=0; Path=/")
          cookieManager.setCookie(url, "$name=; Max-Age=0; Path=/; Domain=.gradescope.com")
        }
      }
    }
    cookieManager.flush()
  }

  private fun captureMicrosoftEmailFromDom(view: WebView) {
    val script = """
      (function() {
        try {
          var el = document.getElementById('displayName');
          if (el && el.textContent && el.textContent.indexOf('@') !== -1) return el.textContent.trim();
          var inp = document.querySelector('input[name="loginfmt"]');
          if (inp && inp.value && inp.value.indexOf('@') !== -1) return inp.value.trim();
          var nodes = document.querySelectorAll('[data-test-id], [data-testid]');
          var emails = [];
          for (var i = 0; i < nodes.length; i++) {
            var id = (nodes[i].getAttribute('data-test-id') || nodes[i].getAttribute('data-testid') || '').trim();
            if (id.indexOf('@') !== -1 && emails.indexOf(id) === -1) emails.push(id);
          }
          if (emails.length === 1) return emails[0];
          var techEmails = emails.filter(function(e) {
            var l = e.toLowerCase();
            return l.endsWith('@technion.ac.il') || l.indexOf('.technion.ac.il') !== -1;
          });
          if (techEmails.length === 1) return techEmails[0];
        } catch (e) {}
        return '';
      })();
    """.trimIndent()
    view.evaluateJavascript(script) { raw ->
      if (raw.isNullOrBlank() || raw == "null") return@evaluateJavascript
      val value = try {
        JSONObject("{\"v\":$raw}").getString("v").trim()
      } catch (_: Exception) {
        ""
      }
      if (value.contains("@")) {
        capturedEmail = value
      }
    }
  }

  private fun prefillGradescopeLoginForm(view: WebView) {
    prefilledGradescopeEmail = true
    val quotedEmail = JSONObject.quote(capturedEmail)
    val script = """
      (function() {
        try {
          var emailInput = document.getElementById('session_email');
          if (emailInput && !emailInput.value && $quotedEmail) {
            emailInput.value = $quotedEmail;
            emailInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
          var rem = document.getElementById('session_remember_me');
          if (rem && !rem.checked) {
            rem.checked = true;
            rem.dispatchEvent(new Event('change', { bubbles: true }));
          }
        } catch (e) {}
      })();
    """.trimIndent()
    view.evaluateJavascript(script, null)
  }

  private fun startSessionPolling(view: WebView) {
    stopSessionPolling()
    var attempts = 0
    val runnable = object : Runnable {
      override fun run() {
        if (completed.get() || isDestroyed || isFinishing) return
        attempts += 1
        verifySessionAndFinish(view)
        if (attempts < POLL_MAX_ATTEMPTS && !completed.get()) {
          handler.postDelayed(this, POLL_INTERVAL_MS)
        }
      }
    }
    pollRunnable = runnable
    handler.postDelayed(runnable, POLL_INTERVAL_MS)
  }

  private fun stopSessionPolling() {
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

  private fun verifySessionAndFinish(view: WebView) {
    if (provider == PROVIDER_GRADESCOPE) {
      verifyGradescopeSessionAndFinish(view)
    } else {
      verifyMoodleSessionAndFinish(view)
    }
  }

  private fun verifyGradescopeSessionAndFinish(view: WebView) {
    val probeScript = """
      (function() {
        try {
          var hasLoginForm = Boolean(document.getElementById('session_email') || document.querySelector('form[action="/login"]'));
          var hasDashboard = Boolean(document.querySelector('.courseList, .courseBox, a[href="/logout"], form[action="/logout"], #assignments-student-table'));
          return JSON.stringify({ ok: Boolean(hasDashboard && !hasLoginForm) });
        } catch (e) {
          return JSON.stringify({ ok: false });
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

      stopSessionPolling()
      view.stopLoading()
      val cm = CookieManager.getInstance()
      cm.flush()
      val gsDomains = listOf(
        "https://gradescope.com/" to "gradescope.com",
        "https://www.gradescope.com/" to "www.gradescope.com"
      )
      val cookies = CookieExtractor.extractAll(
        cookieProvider = { targetUrl -> cm.getCookie(targetUrl) },
        domainTargets = gsDomains
      )
      val resultIntent = Intent()
        .putExtra(EXTRA_PROVIDER, PROVIDER_GRADESCOPE)
        .putExtra(EXTRA_COOKIES_JSON, CookieExtractor.toJsonArray(cookies).toString())
        .putExtra(EXTRA_COOKIES_CLEARED, didClearCookies)
      setResult(RESULT_OK, resultIntent)
      finish()
    }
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

      stopSessionPolling()
      view.stopLoading()
      val cm = CookieManager.getInstance()
      cm.flush()
      val cookies = CookieExtractor.extractAll(cookieProvider = { targetUrl -> cm.getCookie(targetUrl) })
      val resultIntent = Intent()
        .putExtra(EXTRA_PROVIDER, PROVIDER_MOODLE)
        .putExtra(EXTRA_COOKIES_JSON, CookieExtractor.toJsonArray(cookies).toString())
        .putExtra(EXTRA_USER_LABEL, parsed.optString("userLabel", ""))
        .putExtra(EXTRA_USER_EMAIL, capturedEmail)
        .putExtra(EXTRA_COOKIES_CLEARED, didClearCookies)
        .putExtra(EXTRA_SESSKEY, parsed.optString("sesskey", ""))
      setResult(RESULT_OK, resultIntent)
      finish()
    }
  }

  override fun onDestroy() {
    stopSessionPolling()
    webView.stopLoading()
    webView.destroy()
    super.onDestroy()
  }
}
