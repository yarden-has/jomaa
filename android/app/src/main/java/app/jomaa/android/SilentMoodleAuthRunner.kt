package app.jomaa.android

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean

data class SilentMoodleAuthSuccess(
  val cookiesJson: String,
  val userLabel: String,
  val userEmail: String,
  val sesskey: String
)

/**
 * Attempts a fast, invisible Microsoft Entra ID OIDC re-login using a full-size
 * WebView layered behind the dashboard WebView (alpha = 0, non-interactive) so
 * Chromium performs normal layout and JS rendering.
 * Auto-clicks at most ONE remembered account tile or ONE "Stay signed in?" confirm button.
 * Immediately aborts and falls back to interactive AuthActivity if Microsoft requires
 * typing email, password, 2FA/Authenticator, OTP, consent, or displays any error.
 */
class SilentMoodleAuthRunner(
  private val context: Context,
  private val hostContainer: ViewGroup,
  private val emailHint: String,
  private val onSuccess: (SilentMoodleAuthSuccess) -> Unit,
  private val onFallbackToInteractive: () -> Unit
) {
  companion object {
    private const val OIDC_LOGIN_URL = "https://moodle26.technion.ac.il/auth/oidc/?source=loginpage"
    private const val TIMEOUT_MS = 12_000L
    private const val POLL_INTERVAL_MS = 250L

    internal fun buildMicrosoftProbeScript(
      hintEmail: String,
      tileClicked: Boolean,
      kmsiClicked: Boolean
    ): String {
      val safeHint = JSONObject.quote(hintEmail.trim().lowercase())
      return """
        // BEGIN_MS_PROBE_JS
        (function() {
          try {
            var hint = $safeHint;
            var canClickTile = ${!tileClicked};
            var canClickKmsi = ${!kmsiClicked};
            var vw = window.innerWidth || document.documentElement.clientWidth || 10000;
            var vh = window.innerHeight || document.documentElement.clientHeight || 10000;

            var isVisible = function(el) {
              if (!el) return false;
              if (el.closest && el.closest('[aria-hidden="true"], .moveOffScreen, .sr-only, .visually-hidden, [hidden]')) return false;
              var style = window.getComputedStyle(el);
              if (!style || style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') <= 0) {
                return false;
              }
              if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)' || style.clipPath === 'inset(100%)') {
                return false;
              }
              var cssW = parseFloat(style.width);
              var cssH = parseFloat(style.height);
              if (!isNaN(cssW) && !isNaN(cssH) && cssW <= 2 && cssH <= 2 && style.overflow === 'hidden') {
                return false;
              }
              var r = el.getBoundingClientRect();
              if (r.width < 4 || r.height < 4) return false;
              if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return false;
              return true;
            };

            var anyVisible = function(sel) {
              var nodes = document.querySelectorAll(sel);
              for (var i = 0; i < nodes.length; i++) {
                if (isVisible(nodes[i])) return nodes[i];
              }
              return null;
            };

            // Abort immediately if password, email input, 2FA, OTP, MFA proofs, consent, or error is shown
            if (anyVisible('#usernameError, #passwordError, #idSpan_Tile_Error, #errorText, #idDiv_SAOTCAS_Error, #idSpan_SAOTCC_Error_OTC')) {
              return JSON.stringify({ state: 'interactive_needed' });
            }
            if (anyVisible('input[name="passwd"]:not([type="hidden"]):not([tabindex="-1"])')) {
              return JSON.stringify({ state: 'interactive_needed' });
            }
            if (anyVisible('input[name="loginfmt"]:not([type="hidden"]):not([tabindex="-1"])')) {
              return JSON.stringify({ state: 'interactive_needed' });
            }
            if (anyVisible('#idRichContext_DisplaySign, #idDiv_SAOTCAS_Description, #idTxtBx_SAOTCC_OTC, #idDiv_SAOTCS_Proofs, #idBtn_Accept, input[name="ucaccept"]')) {
              return JSON.stringify({ state: 'interactive_needed' });
            }

            // Capture email if visible in #displayName
            var detectedEmail = '';
            var disp = document.getElementById('displayName');
            if (disp && disp.textContent && disp.textContent.indexOf('@') !== -1) {
              detectedEmail = disp.textContent.trim();
            }

            // KMSI "Stay signed in?" confirm screen
            var kmsi = anyVisible('#kmsiTitle, #KmsiCheckboxField, input[name="DontShowAgain"]');
            var stayBtn = anyVisible('#idSIButton9');
            if (kmsi && stayBtn) {
              if (canClickKmsi) {
                var chk = document.querySelector('#KmsiCheckboxField, input[name="DontShowAgain"]');
                if (chk && !chk.checked) chk.click();
                stayBtn.click();
                return JSON.stringify({ state: 'clicked_kmsi', email: detectedEmail });
              }
              return JSON.stringify({ state: 'wait', email: detectedEmail });
            }

            // Remembered "Pick an account" tile screen
            var isOtherTile = function(el) {
              if (!el) return true;
              if (el.id === 'otherTile' || (el.closest && el.closest('#otherTile'))) return true;
              var tid = (el.getAttribute('data-test-id') || el.getAttribute('data-testid') || '').trim().toLowerCase();
              return tid === 'othertile';
            };

            var tiles = [];
            var seenEmails = {};
            var addTile = function(el, email) {
              var clean = String(email || '').trim();
              if (!clean || clean.indexOf('@') === -1) return;
              var key = clean.toLowerCase();
              if (seenEmails[key]) return;
              var clickable = (el.closest && el.closest('[role="button"], button, .table')) || el;
              if (isOtherTile(clickable) || !isVisible(clickable)) return;
              seenEmails[key] = true;
              tiles.push({ el: clickable, email: clean });
            };

            var testIdNodes = document.querySelectorAll('[data-test-id], [data-testid]');
            for (var i = 0; i < testIdNodes.length; i++) {
              var node = testIdNodes[i];
              if (isOtherTile(node)) continue;
              var attrVal = (node.getAttribute('data-test-id') || node.getAttribute('data-testid') || '').trim();
              if (attrVal.indexOf('@') !== -1) {
                addTile(node, attrVal);
              }
            }

            if (tiles.length === 0) {
              var emailRe = /[^\s@]+@[^\s@]+\.[^\s@]+/;
              var fallbackNodes = document.querySelectorAll('#tilesHolder [role="button"], #tilesHolder .table, #tilesHolder button');
              for (var k = 0; k < fallbackNodes.length; k++) {
                var fn = fallbackNodes[k];
                if (isOtherTile(fn) || !isVisible(fn)) continue;
                var m = (fn.textContent || '').match(emailRe);
                if (m && m[0]) {
                  addTile(fn, m[0]);
                }
              }
            }

            if (tiles.length > 0) {
              if (canClickTile) {
                var target = null;
                if (hint) {
                  for (var j = 0; j < tiles.length; j++) {
                    if (tiles[j].email.toLowerCase() === hint) {
                      target = tiles[j];
                      break;
                    }
                  }
                }
                if (!target && tiles.length === 1) {
                  target = tiles[0];
                }
                if (!target && tiles.length > 1) {
                  var technionTiles = tiles.filter(function(t) {
                    var lower = t.email.toLowerCase();
                    return lower.endsWith('@technion.ac.il') || lower.indexOf('.technion.ac.il') !== -1;
                  });
                  if (technionTiles.length === 1) {
                    target = technionTiles[0];
                  }
                }
                if (target) {
                  target.el.click();
                  return JSON.stringify({ state: 'clicked_tile', email: target.email || detectedEmail });
                }
                return JSON.stringify({ state: 'interactive_needed' });
              }
              return JSON.stringify({ state: 'wait', email: detectedEmail });
            }

            return JSON.stringify({ state: 'wait', email: detectedEmail });
          } catch (e) {
            return JSON.stringify({ state: 'wait' });
          }
        })();
        // END_MS_PROBE_JS
      """.trimIndent()
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private val finished = AtomicBoolean(false)
  private var webView: WebView? = null
  private var pollRunnable: Runnable? = null
  private var timeoutRunnable: Runnable? = null

  private var tileClicked = false
  private var kmsiClicked = false
  private var capturedEmail = emailHint.trim()

  @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
  fun start() {
    val wv = WebView(context).apply {
      visibility = View.VISIBLE
      alpha = 0f
      isClickable = false
      isLongClickable = false
      isFocusable = false
      isFocusableInTouchMode = false
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
      setOnTouchListener { _, _ -> false }
      settings.javaScriptEnabled = true
      settings.domStorageEnabled = true
      settings.allowFileAccess = false
      settings.allowContentAccess = false
      settings.userAgentString = settings.userAgentString.replace("; wv", "")
    }
    webView = wv

    val cm = CookieManager.getInstance()
    cm.setAcceptCookie(true)
    cm.setAcceptThirdPartyCookies(wv, true)

    hostContainer.addView(
      wv,
      0,
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT
      )
    )

    wv.webViewClient = object : WebViewClient() {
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
        val urlStr = request.url.toString()
        val hinted = HostAllowlist.applyMicrosoftLoginHintUrl(urlStr, capturedEmail)
        if (hinted != null) {
          view.loadUrl(hinted)
          return true
        }
        val scheme = request.url.scheme?.lowercase() ?: return true
        return scheme != "https" && scheme != "http"
      }

      override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
        super.onPageStarted(view, url, favicon)
        if (url != null && !finished.get()) {
          val hinted = HostAllowlist.applyMicrosoftLoginHintUrl(url, capturedEmail)
          if (hinted != null) {
            view.loadUrl(hinted)
          }
        }
      }

      override fun onPageCommitVisible(view: WebView, url: String?) {
        super.onPageCommitVisible(view, url)
        if (url != null && !finished.get() && HostAllowlist.isMoodleAuthenticatedLandingUrl(url)) {
          probePageState(view, url)
        }
      }

      override fun onPageFinished(view: WebView, url: String?) {
        super.onPageFinished(view, url)
        if (url != null && !finished.get()) {
          probePageState(view, url)
        }
      }

      override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError
      ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
          finishWithFallback()
        }
      }
    }

    val timeout = Runnable { finishWithFallback() }
    timeoutRunnable = timeout
    handler.postDelayed(timeout, TIMEOUT_MS)

    val poller = object : Runnable {
      override fun run() {
        val activeWv = webView
        if (finished.get() || activeWv == null) return
        val currentUrl = activeWv.url ?: ""
        probePageState(activeWv, currentUrl)
        if (!finished.get()) {
          handler.postDelayed(this, POLL_INTERVAL_MS)
        }
      }
    }
    pollRunnable = poller
    handler.postDelayed(poller, POLL_INTERVAL_MS)

    wv.loadUrl(OIDC_LOGIN_URL)
  }

  private fun probePageState(view: WebView, currentUrl: String) {
    if (finished.get()) return
    if (HostAllowlist.isMoodleAuthenticatedLandingUrl(currentUrl)) {
      val moodleScript = """
        (function() {
          try {
            var loggedOut = document.body && document.body.classList && document.body.classList.contains('notloggedin');
            var sesskey = (window.M && window.M.cfg && window.M.cfg.sesskey) ? String(window.M.cfg.sesskey) : '';
            var labelEl = document.querySelector('.usertext, [data-userfullname]');
            var label = labelEl ? (labelEl.getAttribute('data-userfullname') || labelEl.textContent || '').trim() : '';
            return JSON.stringify({ state: (sesskey && !loggedOut) ? 'moodle_ok' : 'wait', sesskey: sesskey, userLabel: label });
          } catch (e) {
            return JSON.stringify({ state: 'wait' });
          }
        })();
      """.trimIndent()
      view.evaluateJavascript(moodleScript) { raw ->
        handleProbeJson(raw)
      }
      return
    }

    if (currentUrl.contains("login.microsoftonline.com", ignoreCase = true)) {
      val msScript = buildMicrosoftProbeScript(
        hintEmail = capturedEmail,
        tileClicked = tileClicked,
        kmsiClicked = kmsiClicked
      )
      view.evaluateJavascript(msScript) { raw ->
        handleProbeJson(raw)
      }
    }
  }

  private fun handleProbeJson(rawResult: String?) {
    if (finished.get() || rawResult.isNullOrBlank() || rawResult == "null") return
    val parsed = try {
      val unwrapped = JSONObject("{\"v\":$rawResult}").getString("v")
      JSONObject(unwrapped)
    } catch (_: Exception) {
      return
    }

    val email = parsed.optString("email", "").trim()
    if (email.contains("@")) {
      capturedEmail = email
    }

    when (parsed.optString("state")) {
      "moodle_ok" -> {
        if (!finished.compareAndSet(false, true)) return
        val cm = CookieManager.getInstance()
        cm.flush()
        val cookies = CookieExtractor.extractAll(cookieProvider = { url -> cm.getCookie(url) })
        val success = SilentMoodleAuthSuccess(
          cookiesJson = CookieExtractor.toJsonArray(cookies).toString(),
          userLabel = parsed.optString("userLabel", ""),
          userEmail = capturedEmail,
          sesskey = parsed.optString("sesskey", "")
        )
        cleanup()
        onSuccess(success)
      }
      "clicked_tile" -> tileClicked = true
      "clicked_kmsi" -> kmsiClicked = true
      "interactive_needed" -> finishWithFallback()
    }
  }

  private fun finishWithFallback() {
    if (!finished.compareAndSet(false, true)) return
    cleanup()
    onFallbackToInteractive()
  }

  fun cancel() {
    if (!finished.compareAndSet(false, true)) return
    cleanup()
  }

  private fun cleanup() {
    pollRunnable?.let { handler.removeCallbacks(it) }
    pollRunnable = null
    timeoutRunnable?.let { handler.removeCallbacks(it) }
    timeoutRunnable = null
    webView?.let { wv ->
      wv.stopLoading()
      hostContainer.removeView(wv)
      wv.destroy()
    }
    webView = null
  }
}
