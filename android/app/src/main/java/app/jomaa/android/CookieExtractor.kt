package app.jomaa.android

import org.json.JSONArray
import org.json.JSONObject

data class ExtractedCookie(
  val name: String,
  val value: String,
  val domain: String,
  val path: String = "/",
  val expires: Long = -1L
)

object CookieExtractor {
  val DEFAULT_DOMAINS: List<Pair<String, String>> = listOf(
    "https://moodle26.technion.ac.il/" to "moodle26.technion.ac.il",
    "https://login.microsoftonline.com/" to "login.microsoftonline.com",
    "https://login.live.com/" to "login.live.com",
    "https://webwork.technion.ac.il/webwork2/" to "webwork.technion.ac.il",
    "https://gradescope.com/" to "gradescope.com",
    "https://www.gradescope.com/" to "www.gradescope.com"
  )

  fun parseCookieHeader(
    rawCookieHeader: String?,
    domain: String,
    path: String = "/"
  ): List<ExtractedCookie> {
    if (rawCookieHeader.isNullOrBlank()) return emptyList()
    val cleanDomain = domain.trim().lowercase().removePrefix(".")
    val cleanPath = path.ifBlank { "/" }
    val deduped = LinkedHashMap<String, ExtractedCookie>()

    for (segment in rawCookieHeader.split(";")) {
      val trimmed = segment.trim()
      if (trimmed.isEmpty()) continue
      val eqIdx = trimmed.indexOf('=')
      if (eqIdx <= 0) continue
      val name = trimmed.substring(0, eqIdx).trim()
      if (name.isEmpty()) continue
      val value = trimmed.substring(eqIdx + 1).trim()
      val key = "$cleanDomain|$cleanPath|$name"
      deduped[key] = ExtractedCookie(
        name = name,
        value = value,
        domain = cleanDomain,
        path = cleanPath,
        expires = -1L
      )
    }

    return deduped.values.toList()
  }

  fun extractAll(
    cookieProvider: (String) -> String?,
    domainTargets: List<Pair<String, String>> = DEFAULT_DOMAINS
  ): List<ExtractedCookie> {
    val deduped = LinkedHashMap<String, ExtractedCookie>()
    for ((url, domain) in domainTargets) {
      val raw = cookieProvider(url)
      for (cookie in parseCookieHeader(raw, domain)) {
        val coveredByParent = deduped.values.any { existing ->
          existing.name == cookie.name &&
            existing.value == cookie.value &&
            existing.path == cookie.path &&
            cookie.domain.endsWith(".${existing.domain}")
        }
        if (coveredByParent) continue
        val key = "${cookie.domain}|${cookie.path}|${cookie.name}"
        deduped[key] = cookie
      }
    }
    return deduped.values.toList()
  }

  fun toJsonArray(cookies: List<ExtractedCookie>): JSONArray {
    val arr = JSONArray()
    for (c in cookies) {
      val obj = JSONObject()
      obj.put("name", c.name)
      obj.put("value", c.value)
      obj.put("domain", c.domain)
      obj.put("path", c.path)
      obj.put("expires", c.expires)
      arr.put(obj)
    }
    return arr
  }
}
