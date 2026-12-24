package app.jomaa.android

import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class OpenAuthOptions(
  val requestId: String,
  val provider: String = AuthActivity.PROVIDER_MOODLE,
  val clearCookies: Boolean = false,
  val silentFirst: Boolean = false,
  val emailHint: String = ""
)

class NativeHttpBridge(
  private val onOpenAuth: (OpenAuthOptions) -> Unit,
  private val onConsumePendingAuth: (requestId: String) -> Unit,
  private val onSetTheme: (theme: String) -> Unit
) : WebViewCompat.WebMessageListener {

  private val okHttpClient: OkHttpClient = OkHttpClient.Builder()
    .dispatcher(
      Dispatcher().apply {
        maxRequests = 64
        maxRequestsPerHost = 10
      }
    )
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(20, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

  private val executor = NativeHttpExecutor(okHttpClient)
  private val workerPool = Executors.newCachedThreadPool()

  @Volatile
  private var attachedWebView: WebView? = null

  @Volatile
  private var latestReplyProxy: JavaScriptReplyProxy? = null

  override fun onPostMessage(
    view: WebView,
    message: WebMessageCompat,
    sourceOrigin: Uri,
    isMainFrame: Boolean,
    replyProxy: JavaScriptReplyProxy
  ) {
    if (!isMainFrame || sourceOrigin.toString() != HostAllowlist.APP_ASSETS_ORIGIN) {
      return
    }
    attachedWebView = view
    latestReplyProxy = replyProxy

    val raw = message.data ?: return
    val payload = try {
      JSONObject(raw)
    } catch (_: Exception) {
      return
    }

    when (payload.optString("type")) {
      "http" -> handleHttpRequest(payload, view, replyProxy)
      "open_auth" -> {
        val id = payload.optString("id")
        if (id.isNotEmpty()) {
          val provider = if (payload.optString("provider") == AuthActivity.PROVIDER_GRADESCOPE) {
            AuthActivity.PROVIDER_GRADESCOPE
          } else {
            AuthActivity.PROVIDER_MOODLE
          }
          onOpenAuth(
            OpenAuthOptions(
              requestId = id,
              provider = provider,
              clearCookies = payload.optBoolean("clearCookies", false),
              silentFirst = payload.optBoolean("silentFirst", false),
              emailHint = payload.optString("emailHint", "")
            )
          )
        }
      }
      "consume_pending_auth" -> {
        val id = payload.optString("id")
        if (id.isNotEmpty()) {
          onConsumePendingAuth(id)
        }
      }
      "set_theme" -> {
        val theme = payload.optString("theme", "dark")
        onSetTheme(theme)
      }
    }
  }

  private fun handleHttpRequest(
    payload: JSONObject,
    view: WebView,
    replyProxy: JavaScriptReplyProxy
  ) {
    val id = payload.optString("id")
    if (id.isEmpty()) return

    val headersMap = LinkedHashMap<String, String>()
    val headersObj = payload.optJSONObject("headers")
    if (headersObj != null) {
      val keys = headersObj.keys()
      while (keys.hasNext()) {
        val name = keys.next()
        headersMap[name] = headersObj.optString(name, "")
      }
    }

    val request = NativeHttpRequest(
      url = payload.optString("url"),
      method = payload.optString("method", "GET"),
      headers = headersMap,
      body = if (payload.has("body") && !payload.isNull("body")) payload.optString("body") else null,
      redirect = payload.optString("redirect", "follow")
    )

    workerPool.execute {
      val result = executor.execute(request)
      val headersArray = JSONArray()
      for ((k, v) in result.headers) {
        headersArray.put(JSONArray().put(k).put(v))
      }
      val reply = JSONObject()
        .put("type", "http_response")
        .put("id", id)
        .put("ok", result.ok)
        .put("status", result.status)
        .put("url", result.url)
        .put("headers", headersArray)
        .put("body", result.body)
      if (!result.errorCode.isNullOrEmpty()) {
        reply.put("errorCode", result.errorCode)
        reply.put("error", result.error ?: result.errorCode)
      }
      postReply(view, replyProxy, reply)
    }
  }

  fun hasActiveProxy(): Boolean = attachedWebView != null && latestReplyProxy != null

  fun deliverAuthResult(
    id: String,
    status: String,
    provider: String = AuthActivity.PROVIDER_MOODLE,
    cookiesJson: String? = null,
    userLabel: String = "",
    userEmail: String = "",
    cookiesCleared: Boolean = false,
    sesskey: String = "",
    error: String = ""
  ) {
    val view = attachedWebView ?: return
    val proxy = latestReplyProxy ?: return
    val cookiesArray = try {
      if (!cookiesJson.isNullOrBlank()) JSONArray(cookiesJson) else JSONArray()
    } catch (_: Exception) {
      JSONArray()
    }
    val payload = JSONObject()
      .put("type", "auth_result")
      .put("id", id)
      .put("status", status)
      .put("provider", provider)
      .put("cookies", cookiesArray)
      .put("userLabel", userLabel)
      .put("userEmail", userEmail)
      .put("cookiesCleared", cookiesCleared)
      .put("sesskey", sesskey)
      .put("error", error)
    postReply(view, proxy, payload)
  }

  fun shutdown() {
    okHttpClient.dispatcher.cancelAll()
    workerPool.shutdownNow()
  }

  private fun postReply(view: WebView, replyProxy: JavaScriptReplyProxy, payload: JSONObject) {
    view.post {
      try {
        replyProxy.postMessage(payload.toString())
      } catch (_: Exception) {
        // Ignore if page navigated or detached
      }
    }
  }
}
