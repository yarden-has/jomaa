package app.jomaa.android

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.SocketTimeoutException

data class NativeHttpRequest(
  val url: String,
  val method: String = "GET",
  val headers: Map<String, String> = emptyMap(),
  val body: String? = null,
  val redirect: String = "follow"
)

data class NativeHttpResponse(
  val ok: Boolean,
  val status: Int,
  val url: String,
  val headers: List<Pair<String, String>>,
  val body: String,
  val errorCode: String? = null,
  val error: String? = null
)

class NativeHttpExecutor(
  private val callFactory: Call.Factory,
  private val maxRedirects: Int = 10
) {
  companion object {
    private val REDIRECT_STATUS_CODES = setOf(301, 302, 303, 307, 308)
  }

  fun execute(req: NativeHttpRequest): NativeHttpResponse {
    var currentHttpUrl = HostAllowlist.parseAllowedOutboundUrl(req.url)
      ?: return errorResponse(req.url, "DISALLOWED_HOST", "Outbound request blocked by host allowlist")

    var currentMethod = req.method.uppercase().ifBlank { "GET" }
    var currentHeaders = LinkedHashMap(req.headers)
    var currentBody = req.body
    val follow = req.redirect != "manual"
    val collectedSetCookies = mutableListOf<Pair<String, String>>()

    val maxHops = if (follow) maxRedirects else 0
    for (hop in 0..maxHops) {
      val okRequest = try {
        buildRequest(currentHttpUrl, currentMethod, currentHeaders, currentBody)
      } catch (e: IllegalArgumentException) {
        return errorResponse(currentHttpUrl.toString(), "INVALID_REQUEST", e.message ?: "Invalid HTTP request")
      }

      val call = callFactory.newCall(okRequest)
      val response = try {
        call.execute()
      } catch (e: SocketTimeoutException) {
        return errorResponse(currentHttpUrl.toString(), "TIMEOUT", e.message ?: "Request timed out")
      } catch (e: IOException) {
        return errorResponse(currentHttpUrl.toString(), "NETWORK_ERROR", e.message ?: "Network error")
      }

      response.use { resp ->
        val hopHeaders = mutableListOf<Pair<String, String>>()
        for (i in 0 until resp.headers.size) {
          val name = resp.headers.name(i)
          val value = resp.headers.value(i)
          hopHeaders.add(name to value)
        }

        val location = resp.header("Location")
        if (follow && resp.code in REDIRECT_STATUS_CODES && !location.isNullOrBlank() && hop < maxHops) {
          for (pair in hopHeaders) {
            if (pair.first.equals("Set-Cookie", ignoreCase = true)) {
              collectedSetCookies.add(pair)
            }
          }
          val resolved = currentHttpUrl.resolve(location)
          val validatedNext = HostAllowlist.parseAllowedOutboundUrl(resolved?.toString())
            ?: return errorResponse(
              resolved?.toString() ?: location,
              "DISALLOWED_HOST",
              "Redirect target blocked by host allowlist"
            )

          if (!validatedNext.host.equals(currentHttpUrl.host, ignoreCase = true)) {
            currentHeaders.entries.removeIf {
              it.key.equals("Cookie", ignoreCase = true) ||
                it.key.equals("Authorization", ignoreCase = true)
            }
          }
          if (resp.code != 307 && resp.code != 308) {
            currentMethod = "GET"
            currentBody = null
            currentHeaders.entries.removeIf { it.key.equals("Content-Type", ignoreCase = true) }
          }
          currentHttpUrl = validatedNext
          continue
        }

        val bodyText = try {
          resp.body?.string() ?: ""
        } catch (e: SocketTimeoutException) {
          return errorResponse(resp.request.url.toString(), "TIMEOUT", e.message ?: "Body read timed out")
        } catch (e: IOException) {
          return errorResponse(resp.request.url.toString(), "NETWORK_ERROR", e.message ?: "Body read failed")
        }

        val mergedHeaders = mutableListOf<Pair<String, String>>()
        mergedHeaders.addAll(collectedSetCookies)
        mergedHeaders.addAll(hopHeaders)

        return NativeHttpResponse(
          ok = resp.isSuccessful,
          status = resp.code,
          url = resp.request.url.toString(),
          headers = mergedHeaders,
          body = bodyText
        )
      }
    }

    return errorResponse(currentHttpUrl.toString(), "NETWORK_ERROR", "Too many redirects")
  }

  private fun buildRequest(
    httpUrl: okhttp3.HttpUrl,
    method: String,
    headers: Map<String, String>,
    body: String?
  ): Request {
    val builder = Request.Builder().url(httpUrl)
    var contentTypeHeader: String? = null
    for ((name, value) in headers) {
      if (name.equals("Content-Type", ignoreCase = true)) {
        contentTypeHeader = value
      }
      builder.header(name, value)
    }

    val isBodylessMethod = method == "GET" || method == "HEAD"
    val requiresBody = method == "POST" || method == "PUT" || method == "PATCH"
    val requestBody = when {
      isBodylessMethod -> null
      body != null -> body.toRequestBody(contentTypeHeader?.toMediaTypeOrNull())
      requiresBody -> "".toRequestBody(contentTypeHeader?.toMediaTypeOrNull())
      else -> null
    }
    builder.method(method, requestBody)
    return builder.build()
  }

  private fun errorResponse(url: String, code: String, message: String): NativeHttpResponse {
    return NativeHttpResponse(
      ok = false,
      status = 0,
      url = url,
      headers = emptyList(),
      body = "",
      errorCode = code,
      error = message
    )
  }
}
