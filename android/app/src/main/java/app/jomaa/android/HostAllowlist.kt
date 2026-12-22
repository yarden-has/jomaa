package app.jomaa.android

import java.net.URI

object HostAllowlist {
  const val APP_ASSETS_HOST = "appassets.androidplatform.net"
  const val APP_ASSETS_ORIGIN = "https://$APP_ASSETS_HOST"

  private val ALLOWED_SUFFIXES = listOf(
    "technion.ac.il",
    "microsoftonline.com",
    "live.com",
    "microsoft.com",
    "gradescope.com",
    "turnitin.com"
  )

  fun isAllowedOutboundUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val uri = try {
      URI(rawUrl.trim())
    } catch (_: Exception) {
      return false
    }
    if (!"https".equals(uri.scheme, ignoreCase = true)) return false
    if (!uri.rawUserInfo.isNullOrEmpty()) return false
    val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
    if (host.isEmpty()) return false
    return ALLOWED_SUFFIXES.any { allowed ->
      host == allowed || host.endsWith(".$allowed")
    }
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
