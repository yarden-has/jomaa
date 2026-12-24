package app.jomaa.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CookieExtractorTest {
  @Test
  fun parsesStandardCookieHeader() {
    val cookies = CookieExtractor.parseCookieHeader(
      "MoodleSession=abc123; MOODLEID1_=xyz",
      "moodle26.technion.ac.il"
    )
    assertEquals(2, cookies.size)
    assertEquals(ExtractedCookie("MoodleSession", "abc123", "moodle26.technion.ac.il", "/", -1L), cookies[0])
    assertEquals(ExtractedCookie("MOODLEID1_", "xyz", "moodle26.technion.ac.il", "/", -1L), cookies[1])
  }

  @Test
  fun preservesEqualsInsideBase64OrJwtCookieValues() {
    val cookies = CookieExtractor.parseCookieHeader(
      "ESTSAUTHPersistent=0.AXEA==abc=def==; buid=tok=1=2",
      "login.microsoftonline.com"
    )
    assertEquals(2, cookies.size)
    assertEquals("0.AXEA==abc=def==", cookies[0].value)
    assertEquals("tok=1=2", cookies[1].value)
  }

  @Test
  fun deduplicatesByDomainPathAndNameKeepingLatest() {
    val cookies = CookieExtractor.parseCookieHeader(
      "MoodleSession=old; MoodleSession=fresh",
      "moodle26.technion.ac.il"
    )
    assertEquals(1, cookies.size)
    assertEquals("fresh", cookies[0].value)
  }

  @Test
  fun ignoresNullBlankAndMalformedSegments() {
    assertTrue(CookieExtractor.parseCookieHeader(null, "moodle26.technion.ac.il").isEmpty())
    assertTrue(CookieExtractor.parseCookieHeader("   ", "moodle26.technion.ac.il").isEmpty())
    val cookies = CookieExtractor.parseCookieHeader(
      " ; =noname; invalidsegment; ValidKey=val1; ",
      "moodle26.technion.ac.il"
    )
    assertEquals(1, cookies.size)
    assertEquals("ValidKey", cookies[0].name)
    assertEquals("val1", cookies[0].value)
  }

  @Test
  fun extractsAcrossAllDefaultDomainsAndSerializesJson() {
    val map = mapOf(
      "https://moodle26.technion.ac.il/" to "MoodleSession=m1",
      "https://login.microsoftonline.com/" to "ESTSAUTHPersistent=ms==1",
      "https://login.live.com/" to "WLSSC=live1",
      "https://webwork.technion.ac.il/webwork2/" to "WeBWorKCourseAuthen=ww1",
      "https://gradescope.com/" to "_gradescope_session=gs1",
      "https://www.gradescope.com/" to "signed_token=gs2"
    )
    val extracted = CookieExtractor.extractAll({ url -> map[url] })
    assertEquals(6, extracted.size)
    val json = CookieExtractor.toJsonArray(extracted)
    assertEquals(6, json.length())
    val first = json.getJSONObject(0)
    assertEquals("MoodleSession", first.getString("name"))
    assertEquals("m1", first.getString("value"))
    assertEquals("moodle26.technion.ac.il", first.getString("domain"))
    assertEquals("/", first.getString("path"))
    assertEquals(-1L, first.getLong("expires"))
  }

  @Test
  fun deduplicatesParentDomainCookieReturnedOnSubdomain() {
    val map = mapOf(
      "https://gradescope.com/" to "_gradescope_session=shared_tok",
      "https://www.gradescope.com/" to "_gradescope_session=shared_tok; www_only=1"
    )
    val extracted = CookieExtractor.extractAll(cookieProvider = { url -> map[url] })
    val gsSessionCookies = extracted.filter { it.name == "_gradescope_session" }
    assertEquals(1, gsSessionCookies.size)
    assertEquals("gradescope.com", gsSessionCookies[0].domain)
    assertEquals(1, extracted.count { it.name == "www_only" && it.domain == "www.gradescope.com" })
  }
}
