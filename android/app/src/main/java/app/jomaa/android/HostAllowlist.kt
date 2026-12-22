package app.jomaa.android

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URI

object HostAllowlist {
  const val APP_ASSETS_HOST = "appassets.androidplatform.net"
  const val APP_ASSETS_ORIGIN = "https://$APP_ASSETS_HOST"
  const val MOODLE_HOST = "moodle26.technion.ac.il"

  private val ALLOWED_SUFFIXES = listOf(
    "technion.ac.il",
    "microsoftonline.com",
    "live.com",
    "microsoft.com",
    "gradescope.com",
    "turnitin.com"
  )

  fun parseAllowedOutboundUrl(rawUrl: String?): HttpUrl? {
    if (rawUrl.isNullOrBlank()) return null
    val trimmed = rawUrl.trim()
    val httpUrl = trimmed.toHttpUrlOrNull() ?: return null
    if (httpUrl.scheme != "https") return null
    if (httpUrl.username.isNotEmpty() || httpUrl.password.isNotEmpty()) return null
    val host = httpUrl.host.lowercase().trimEnd('.')
    if (host.isEmpty()) return null
    val allowed = ALLOWED_SUFFIXES.any { suffix ->
      host == suffix || host.endsWith(".$suffix")
    }
    return if (allowed) httpUrl else null
  }

  fun isAllowedOutboundUrl(rawUrl: String?): Boolean = parseAllowedOutboundUrl(rawUrl) != null

  fun isMoodleAuthenticatedLandingUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val httpUrl = rawUrl.trim().toHttpUrlOrNull() ?: return false
    if (httpUrl.scheme != "https") return false
    if (!httpUrl.host.equals(MOODLE_HOST, ignoreCase = true)) return false
    val path = httpUrl.encodedPath.lowercase()
    return !path.contains("/login/") && !path.contains("/auth/oidc/")
  }

  fun isSafeExternalBrowserUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val uri = try {
      URI(rawUrl.trim())
    } catch (_: Exception) {
      return false
    }
    val scheme = uri.scheme?.lowercase() ?: return false
    if (scheme != "https" && scheme != "http") return false
    val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
    if (host.isEmpty() || host == APP_ASSETS_HOST) return false
    return true
  }
}
