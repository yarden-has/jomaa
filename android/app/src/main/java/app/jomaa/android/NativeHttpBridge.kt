package app.jomaa.android

import android.net.Uri
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

class NativeHttpBridge(
  private val onOpenAuth: (requestId: String, clearCookies: Boolean) -> Unit,
  private val onSetTheme: (theme: String) -> Unit
) : WebViewCompat.WebMessageListener {

  private val manualClient: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .writeTimeout(20, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .build()

  private val followClient: OkHttpClient = manualClient.newBuilder()
    .followRedirects(true)
    .followSslRedirects(true)
    .build()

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
          val clearCookies = payload.optBoolean("clearCookies", false)
          onOpenAuth(id, clearCookies)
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
    val url = payload.optString("url")
    val method = payload.optString("method", "GET").uppercase()
    val redirect = payload.optString("redirect", "follow")
    if (id.isEmpty()) return

    if (!HostAllowlist.isAllowedOutboundUrl(url)) {
      postReply(
        view,
        replyProxy,
        JSONObject()
          .put("type", "http_response")
          .put("id", id)
          .put("ok", false)
          .put("status", 0)
          .put("url", url)
          .put("headers", JSONArray())
          .put("body", "")
          .put("errorCode", "DISALLOWED_HOST")
          .put("error", "Outbound request blocked by host allowlist")
      )
      return
    }

    val requestBuilder = try {
      Request.Builder().url(url)
    } catch (e: IllegalArgumentException) {
      postReply(
        view,
        replyProxy,
        JSONObject()
          .put("type", "http_response")
          .put("id", id)
          .put("ok", false)
          .put("status", 0)
          .put("url", url)
          .put("headers", JSONArray())
          .put("body", "")
          .put("errorCode", "NETWORK_ERROR")
          .put("error", e.message ?: "Invalid URL")
      )
      return
    }

    var contentTypeHeader: String? = null
    val headersObj = payload.optJSONObject("headers")
    if (headersObj != null) {
      val keys = headersObj.keys()
      while (keys.hasNext()) {
        val name = keys.next()
        val value = headersObj.optString(name, "")
        if (name.equals("Content-Type", ignoreCase = true)) {
          contentTypeHeader = value
        }
        requestBuilder.header(name, value)
      }
    }

    val needsBody = method == "POST" || method == "PUT" || method == "PATCH"
    val hasExplicitBody = payload.has("body") && !payload.isNull("body")
    val requestBody = when {
      hasExplicitBody -> payload.optString("body", "").toRequestBody(contentTypeHeader?.toMediaTypeOrNull())
      needsBody -> "".toRequestBody(contentTypeHeader?.toMediaTypeOrNull())
      else -> null
    }
    requestBuilder.method(method, requestBody)

    val client = if (redirect == "manual") manualClient else followClient
    client.newCall(requestBuilder.build()).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        val code = if (e is SocketTimeoutException) "TIMEOUT" else "NETWORK_ERROR"
        postReply(
          view,
          replyProxy,
          JSONObject()
            .put("type", "http_response")
            .put("id", id)
            .put("ok", false)
            .put("status", 0)
            .put("url", url)
            .put("headers", JSONArray())
            .put("body", "")
            .put("errorCode", code)
            .put("error", e.message ?: code)
        )
      }

      override fun onResponse(call: Call, response: Response) {
        response.use { resp ->
          val headersArray = JSONArray()
          val respHeaders = resp.headers
          for (i in 0 until respHeaders.size) {
            headersArray.put(JSONArray().put(respHeaders.name(i)).put(respHeaders.value(i)))
          }
          val bodyText = try {
            resp.body?.string() ?: ""
          } catch (_: IOException) {
            ""
          }
          postReply(
            view,
            replyProxy,
            JSONObject()
              .put("type", "http_response")
              .put("id", id)
              .put("ok", resp.isSuccessful)
              .put("status", resp.code)
              .put("url", resp.request.url.toString())
              .put("headers", headersArray)
              .put("body", bodyText)
          )
        }
      }
    })
  }

  fun deliverAuthResult(
    id: String,
    status: String,
    cookiesJson: String? = null,
    userLabel: String = "",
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
      .put("cookies", cookiesArray)
      .put("userLabel", userLabel)
      .put("error", error)
    postReply(view, proxy, payload)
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
