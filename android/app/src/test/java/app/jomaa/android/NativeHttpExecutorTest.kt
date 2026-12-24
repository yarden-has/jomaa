package app.jomaa.android

import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.net.SocketTimeoutException

class NativeHttpExecutorTest {

  private fun fakeCallFactory(handler: (Request) -> Response): Call.Factory = Call.Factory { req ->
    object : Call {
      private var executed = false
      override fun request(): Request = req
      override fun execute(): Response {
        executed = true
        return handler(req)
      }
      override fun enqueue(responseCallback: Callback) {
        executed = true
        try {
          responseCallback.onResponse(this, handler(req))
        } catch (e: IOException) {
          responseCallback.onFailure(this, e)
        }
      }
      override fun cancel() {}
      override fun isExecuted(): Boolean = executed
      override fun isCanceled(): Boolean = false
      override fun timeout(): Timeout = Timeout.NONE
      override fun clone(): Call = this
    }
  }

  private fun resp(
    req: Request,
    code: Int,
    body: String = "",
    headers: List<Pair<String, String>> = emptyList(),
    rawBody: ResponseBody? = null
  ): Response {
    val b = Response.Builder()
      .request(req)
      .protocol(Protocol.HTTP_1_1)
      .code(code)
      .message("OK")
      .body(rawBody ?: body.toResponseBody("text/html".toMediaType()))
    for ((k, v) in headers) b.addHeader(k, v)
    return b.build()
  }

  @Test
  fun blocksRedirectToUntrustedHostDuringFollowMode() {
    val factory = fakeCallFactory { req ->
      resp(req, 302, headers = listOf("Location" to "https://evil.example.com/steal"))
    }
    val executor = NativeHttpExecutor(factory)
    val result = executor.execute(
      NativeHttpRequest(
        url = "https://moodle26.technion.ac.il/my/",
        method = "GET",
        headers = mapOf("Cookie" to "MoodleSession=secret"),
        body = null,
        redirect = "follow"
      )
    )
    assertFalse(result.ok)
    assertEquals("DISALLOWED_HOST", result.errorCode)
    assertTrue(
      "Expected blocked host in error message, got: ${result.error}",
      result.error?.contains("evil.example.com") == true
    )
  }

  @Test
  fun sendsBrowserDefaultsAndOmitsBlankCookieHeader() {
    var captured: Request? = null
    val factory = fakeCallFactory { req ->
      captured = req
      resp(req, 200, body = "ok")
    }
    val executor = NativeHttpExecutor(factory)
    val result = executor.execute(
      NativeHttpRequest(
        url = "https://lti.int.turnitin.com/launch/gs",
        method = "POST",
        headers = mapOf("Cookie" to "   ", "Content-Type" to "application/x-www-form-urlencoded"),
        body = "iss=moodle",
        redirect = "manual"
      )
    )
    assertTrue(result.ok)
    val sent = captured!!
    assertNull("Blank Cookie header must be omitted", sent.header("Cookie"))
    assertTrue(
      "Default User-Agent should be Chrome-like, got: ${sent.header("User-Agent")}",
      sent.header("User-Agent")?.contains("Chrome/") == true
    )
    assertTrue(
      "Default Accept header should include text/html, got: ${sent.header("Accept")}",
      sent.header("Accept")?.contains("text/html") == true
    )
  }

  @Test
  fun stripsCookieOnCrossHostRedirectAndPreservesIntermediateSetCookies() {
    val seenRequests = mutableListOf<Request>()
    val factory = fakeCallFactory { req ->
      seenRequests.add(req)
      when (req.url.host) {
        "moodle26.technion.ac.il" -> resp(
          req,
          302,
          headers = listOf(
            "Location" to "https://login.microsoftonline.com/oauth2/authorize",
            "Set-Cookie" to "MoodleSession=hop1; Path=/"
          )
        )
        "login.microsoftonline.com" -> resp(
          req,
          200,
          body = "<html>Sign in</html>",
          headers = listOf("Set-Cookie" to "buid=hop2; Path=/")
        )
        else -> error("Unexpected host: ${req.url.host}")
      }
    }

    val executor = NativeHttpExecutor(factory)
    val result = executor.execute(
      NativeHttpRequest(
        url = "https://moodle26.technion.ac.il/my/",
        method = "GET",
        headers = mapOf("Cookie" to "MoodleSession=secret_moodle"),
        body = null,
        redirect = "follow"
      )
    )

    assertTrue(result.ok)
    assertEquals(200, result.status)
    assertEquals("https://login.microsoftonline.com/oauth2/authorize", result.url)
    assertEquals(2, seenRequests.size)
    assertEquals("MoodleSession=secret_moodle", seenRequests[0].header("Cookie"))
    assertNull("Cookie header must be stripped on cross-host redirect", seenRequests[1].header("Cookie"))
    val setCookies = result.headers.filter { it.first.equals("Set-Cookie", ignoreCase = true) }.map { it.second }
    assertEquals(listOf("MoodleSession=hop1; Path=/", "buid=hop2; Path=/"), setCookies)
  }

  @Test
  fun propagatesBodyReadIoExceptionAsNetworkErrorOrTimeoutInsteadOfEmpty200() {
    val throwingBody = object : ResponseBody() {
      override fun contentType() = "text/html".toMediaType()
      override fun contentLength() = -1L
      override fun source(): BufferedSource = object : Source {
        override fun read(sink: Buffer, byteCount: Long): Long = throw SocketTimeoutException("read timed out")
        override fun timeout(): Timeout = Timeout.NONE
        override fun close() {}
      }.buffer()
    }

    val factory = fakeCallFactory { req -> resp(req, 200, rawBody = throwingBody) }
    val executor = NativeHttpExecutor(factory)
    val result = executor.execute(
      NativeHttpRequest(
        url = "https://moodle26.technion.ac.il/my/",
        method = "GET",
        headers = emptyMap(),
        body = null,
        redirect = "follow"
      )
    )
    assertFalse(result.ok)
    assertEquals("TIMEOUT", result.errorCode)
  }

  @Test
  fun invalidHeaderNameOrGetWithBodyReturnsStructuredErrorWithoutCrashing() {
    val factory = fakeCallFactory { req -> resp(req, 200, body = "ok") }
    val executor = NativeHttpExecutor(factory)

    val badHeader = executor.execute(
      NativeHttpRequest(
        url = "https://moodle26.technion.ac.il/my/",
        method = "GET",
        headers = mapOf("Bad\nHeader" to "val"),
        body = null,
        redirect = "follow"
      )
    )
    assertFalse(badHeader.ok)
    assertEquals("INVALID_REQUEST", badHeader.errorCode)

    val getWithBody = executor.execute(
      NativeHttpRequest(
        url = "https://moodle26.technion.ac.il/my/",
        method = "GET",
        headers = emptyMap(),
        body = "should-not-crash",
        redirect = "follow"
      )
    )
    assertTrue("GET ignores body safely without throwing", getWithBody.ok)
  }
}
