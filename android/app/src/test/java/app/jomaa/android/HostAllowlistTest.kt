package app.jomaa.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HostAllowlistTest {
  @Test
  fun allowsExpectedTechnionMicrosoftGradescopeAndTurnitinHttpsUrls() {
    val allowed = listOf(
      "https://moodle26.technion.ac.il/my/",
      "https://technion.ac.il/",
      "https://webwork.technion.ac.il/webwork2/01040012_2627a/",
      "https://login.microsoftonline.com/common/oauth2/authorize",
      "https://login.live.com/ppsecure/post.srf",
      "https://account.microsoft.com/auth",
      "https://www.gradescope.com/courses/777111",
      "https://gradescope.com/courses/777111",
      "https://www.gradescope.eu/courses/777111",
      "https://www.gradescope.ca/courses/777111",
      "https://lti.int.turnitin.com/launch/gs",
      "https://api.turnitinuk.com/launch",
      "https://lti.tii.com/launch"
    )
    for (url in allowed) {
      assertTrue("Expected allowed: $url", HostAllowlist.isAllowedOutboundUrl(url))
    }
  }

  @Test
  fun rejectsCleartextLookalikesUserinfoAndInvalidUrls() {
    val blocked = listOf(
      null,
      "",
      "   ",
      "http://moodle26.technion.ac.il/my/",
      "https://technion.ac.il.evil.com/my/",
      "https://evil-technion.ac.il/my/",
      "https://technion.ac.il@evil.com/my/",
      "https://user:pass@moodle26.technion.ac.il/my/",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "not a url"
    )
    for (url in blocked) {
      assertFalse("Expected blocked: $url", HostAllowlist.isAllowedOutboundUrl(url))
    }
  }

  @Test
  fun externalBrowserUrlCheckAllowsOnlyHttpAndHttpsNonAssetHosts() {
    assertTrue(HostAllowlist.isSafeExternalBrowserUrl("https://moodle26.technion.ac.il/mod/assign/view.php?id=1"))
    assertTrue(HostAllowlist.isSafeExternalBrowserUrl("http://example.com/resource"))
    assertFalse(HostAllowlist.isSafeExternalBrowserUrl("https://appassets.androidplatform.net/web/index.html"))
    assertFalse(HostAllowlist.isSafeExternalBrowserUrl("javascript:alert(1)"))
    assertFalse(HostAllowlist.isSafeExternalBrowserUrl("file:///data/data/app.jomaa.android/files/x"))
    assertFalse(HostAllowlist.isSafeExternalBrowserUrl("intent://scan/#Intent;end"))
    assertFalse(HostAllowlist.isSafeExternalBrowserUrl(null))
  }

  @Test
  fun moodleLandingCheckEnforcesExactHostAndNonAuthPath() {
    assertTrue(HostAllowlist.isMoodleAuthenticatedLandingUrl("https://moodle26.technion.ac.il/my/"))
    assertTrue(HostAllowlist.isMoodleAuthenticatedLandingUrl("https://moodle26.technion.ac.il/"))
    assertFalse(HostAllowlist.isMoodleAuthenticatedLandingUrl("https://moodle26.technion.ac.il/login/index.php"))
    assertFalse(HostAllowlist.isMoodleAuthenticatedLandingUrl("https://moodle26.technion.ac.il/auth/oidc/"))
    assertFalse(HostAllowlist.isMoodleAuthenticatedLandingUrl("https://moodle26.technion.ac.il.evil.com/my/"))
    assertFalse(HostAllowlist.isMoodleAuthenticatedLandingUrl("http://moodle26.technion.ac.il/my/"))
  }

  @Test
  fun skippableMoodleAuthAssetBlocksOnlyHeavyMoodleStaticAssets() {
    assertTrue(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/theme/image.php/boost/core/1/i/course"))
    assertTrue(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/pluginfile.php/123/course/overviewfiles/banner.png"))
    assertTrue(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/theme/styles.php/boost/1/all.css"))
    assertTrue(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/lib/fonts/Heebo.woff2"))
    assertFalse(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/my/"))
    assertFalse(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/auth/oidc/?source=loginpage"))
    assertFalse(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://moodle26.technion.ac.il/lib/requirejs.php/1/core.js"))
    assertFalse(HostAllowlist.isSkippableMoodleAuthAssetUrl("https://login.microsoftonline.com/assets/logo.png"))
  }

  @Test
  fun microsoftLoginHintStripsPromptAndAppendsEmail() {
    val rewritten = HostAllowlist.applyMicrosoftLoginHintUrl(
      "https://login.microsoftonline.com/tenant/oauth2/authorize?client_id=1&prompt=select_account",
      "student@campus.technion.ac.il"
    )
    assertTrue(rewritten != null && rewritten.contains("login_hint=student%40campus.technion.ac.il"))
    assertFalse(rewritten!!.contains("prompt="))
    // Already hinted without prompt -> null (no redirect loop)
    assertTrue(HostAllowlist.applyMicrosoftLoginHintUrl(rewritten, "student@campus.technion.ac.il") == null)
    // Non-email display name -> null
    assertTrue(
      HostAllowlist.applyMicrosoftLoginHintUrl(
        "https://login.microsoftonline.com/tenant/oauth2/authorize?client_id=1",
        "Yarden Cohen"
      ) == null
    )
  }

  @Test
  fun gradescopeDashboardLandingCheckExcludesLoginAndAuthPaths() {
    assertTrue(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://www.gradescope.com/"))
    assertTrue(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://www.gradescope.com/account"))
    assertTrue(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://gradescope.com/courses/1435821"))
    assertFalse(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://www.gradescope.com/login"))
    assertFalse(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://www.gradescope.com/reset_password"))
    assertFalse(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://www.gradescope.com/saml"))
    assertFalse(HostAllowlist.isGradescopeAuthenticatedDashboardUrl("https://gradescope.com.evil.com/"))
  }
}
