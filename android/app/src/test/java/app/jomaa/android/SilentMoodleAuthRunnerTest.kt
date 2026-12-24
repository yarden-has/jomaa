package app.jomaa.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SilentMoodleAuthRunnerTest {
  @Test
  fun probeScriptQuotesEmailHintAndRespectsSingleShotFlags() {
    val firstPass = SilentMoodleAuthRunner.buildMicrosoftProbeScript(
      hintEmail = "Student@Campus.Technion.AC.IL",
      tileClicked = false,
      kmsiClicked = false
    )
    assertTrue(firstPass.contains("\"student@campus.technion.ac.il\""))
    assertTrue(firstPass.contains("var canClickTile = true;"))
    assertTrue(firstPass.contains("var canClickKmsi = true;"))

    val secondPass = SilentMoodleAuthRunner.buildMicrosoftProbeScript(
      hintEmail = "weird\"quote\\test@campus.technion.ac.il",
      tileClicked = true,
      kmsiClicked = true
    )
    assertTrue(secondPass.contains("var canClickTile = false;"))
    assertTrue(secondPass.contains("var canClickKmsi = false;"))
    assertFalse(secondPass.contains("weird\"quote"))
  }
}
