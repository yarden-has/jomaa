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
    "gradescope.ca",
    "gradescope.eu",
    "turnitin.com",
    "turnitinuk.com",
    "tii.com"
  )

  private val SKIPPABLE_ASSET_EXTENSIONS = listOf(
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico",
    ".css", ".woff", ".woff2", ".ttf", ".eot"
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

  fun describeHostForError(rawUrl: String?): String {
    if (rawUrl.isNullOrBlank()) return "empty"
    val parsed = rawUrl.trim().toHttpUrlOrNull()
    if (parsed != null) return "${parsed.scheme}://${parsed.host}"
    return try {
      val uri = URI(rawUrl.trim())
      "${uri.scheme ?: "unknown"}://${uri.host ?: "unknown"}"
    } catch (_: Exception) {
      "invalid-url"
    }
  }

  fun applyMicrosoftLoginHintUrl(rawUrl: String?, email: String?): String? {
    if (rawUrl.isNullOrBlank() || email.isNullOrBlank()) return null
    val cleanEmail = email.trim()
    if (!cleanEmail.contains("@")) return null
    val httpUrl = rawUrl.trim().toHttpUrlOrNull() ?: return null
    val host = httpUrl.host.lowercase()
    if (host != "login.microsoftonline.com" && !host.endsWith(".login.microsoftonline.com")) {
      return null
    }
    val path = httpUrl.encodedPath.lowercase()
    if (!path.contains("/oauth2/authorize") && !path.contains("/oauth2/v2.0/authorize") && !path.contains("/saml2")) {
      return null
    }
    val existingHint = httpUrl.queryParameter("login_hint")
    val hasPrompt = httpUrl.queryParameter("prompt") != null
    if (existingHint != null && existingHint.equals(cleanEmail, ignoreCase = true) && !hasPrompt) {
      return null
    }
    val rebuilt = httpUrl.newBuilder()
      .removeAllQueryParameters("prompt")
      .setQueryParameter("login_hint", cleanEmail)
      .build()
    return rebuilt.toString()
  }

  fun isMoodleAuthenticatedLandingUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val httpUrl = rawUrl.trim().toHttpUrlOrNull() ?: return false
    if (httpUrl.scheme != "https") return false
    if (!httpUrl.host.equals(MOODLE_HOST, ignoreCase = true)) return false
    val path = httpUrl.encodedPath.lowercase()
    return !path.contains("/login/") && !path.contains("/auth/oidc/")
  }

  fun isGradescopeAuthenticatedDashboardUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val httpUrl = rawUrl.trim().toHttpUrlOrNull() ?: return false
    if (httpUrl.scheme != "https") return false
    val host = httpUrl.host.lowercase()
    if (host != "www.gradescope.com" && host != "gradescope.com") return false
    val path = httpUrl.encodedPath.lowercase()
    return !path.startsWith("/login") &&
      !path.startsWith("/reset_password") &&
      !path.startsWith("/saml") &&
      !path.startsWith("/auth/") &&
      !path.startsWith("/logout")
  }

  fun isSkippableMoodleAuthAssetUrl(rawUrl: String?): Boolean {
    if (rawUrl.isNullOrBlank()) return false
    val httpUrl = rawUrl.trim().toHttpUrlOrNull() ?: return false
    if (httpUrl.scheme != "https") return false
    if (!httpUrl.host.equals(MOODLE_HOST, ignoreCase = true)) return false
    val path = httpUrl.encodedPath.lowercase()
    if (path.contains("/login/") || path.contains("/auth/oidc/")) return false
    if (
      path.startsWith("/theme/image.php") ||
      path.startsWith("/theme/styles.php") ||
      path.startsWith("/theme/font.php") ||
      path.startsWith("/pluginfile.php")
    ) {
      return true
    }
    return SKIPPABLE_ASSET_EXTENSIONS.any { path.endsWith(it) }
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
