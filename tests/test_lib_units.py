from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def strip_es_syntax(js_code: str) -> str:
    lines = []
    for line in js_code.splitlines():
        s = line.strip()
        if s.startswith("import "):
            continue
        if s.startswith("export async function "):
            line = line.replace("export async function ", "async function ", 1)
        elif s.startswith("export function "):
            line = line.replace("export function ", "function ", 1)
        elif s.startswith("export const "):
            line = line.replace("export const ", "const ", 1)
        elif s.startswith("export default "):
            line = line.replace("export default ", "", 1)
        lines.append(line)
    return "\n".join(lines)


def run_js_module_test(module_paths: list[Path], script_body: str):
    bundle_parts = [strip_es_syntax(p.read_text(encoding="utf-8")) for p in module_paths]
    bundle = "\n".join(bundle_parts) + "\n" + script_body
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True)
        page = browser.new_page()
        res = page.evaluate(f"async () => {{ {bundle} }}")
        browser.close()
        return res


def test_dates_and_cookies():
    res = run_js_module_test(
        [ROOT / "api" / "_lib" / "dates.js", ROOT / "api" / "_lib" / "cookies.js"],
        """
        const nowTs = 1794000000; // 2026-11-06
        const m1 = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM מסתיים: יום חמישי, 12 נובמבר 2026, 11:59 PM",
            nowTs
        );
        const mFuture = parseMoodleActivityDates(
            "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM מסתיים: יום שלישי, 1 דצמבר 2026, 11:59 PM",
            nowTs
        );
        const mOnlyOpen = parseMoodleActivityDates(
            "נפתח: יום שלישי, 3 נובמבר 2026, 12:00 AM",
            nowTs
        );
        const mOnlyFutureOpen = parseMoodleActivityDates(
            "ייפתח: יום שישי, 20 נובמבר 2026, 1:00 PM",
            nowTs
        );
        const wwFuture = parseWebworkDates("ייפתח ב-25.11.2026 @ 06:00.", "not-open", nowTs);
        const wwOpen = parseWebworkDates("Open. Due 08.11.2026 @ 23:59.", "open", nowTs);
        const wwClosed = parseWebworkDates("Closed. Due 01.11.2026 @ 23:59.", "past-due", nowTs);
        const key1 = extractCourseKey("חשבון דיפרנציאלי ואינטגרלי 1ת' - חורף - 01040012 (01040012_2627a)");

        const jar = mergeCookieJars(
            [{ name: "MoodleSession", value: "old", domain: "moodle26.technion.ac.il", path: "/" }],
            parseSetCookieHeaders(["MoodleSession=newval; Path=/; Secure; HttpOnly"], "https://moodle26.technion.ac.il/my/")
        );
        const hdr = serializeCookieHeader(jar, "https://moodle26.technion.ac.il/lib/ajax/service.php");

        return { m1, mFuture, mOnlyOpen, mOnlyFutureOpen, wwFuture, wwOpen, wwClosed, key1, hdr };
        """,
    )
    assert res["m1"]["start_timestamp"] is not None
    assert res["m1"]["due_timestamp"] is not None
    assert res["m1"]["due_timestamp"] > res["m1"]["start_timestamp"]
    assert res["m1"]["open_state"] == "open"
    assert res["mFuture"]["open_state"] == "not_open"
    assert res["mFuture"]["start_timestamp"] is not None
    assert res["mFuture"]["due_timestamp"] is not None
    assert res["mOnlyOpen"]["start_timestamp"] is not None
    assert res["mOnlyOpen"]["due_timestamp"] is None
    assert res["mOnlyOpen"]["open_state"] == "open"
    assert res["mOnlyFutureOpen"]["start_timestamp"] is not None
    assert res["mOnlyFutureOpen"]["due_timestamp"] is None
    assert res["mOnlyFutureOpen"]["open_state"] == "not_open"
    assert res["wwFuture"]["open_state"] == "not_open"
    assert res["wwFuture"]["start_timestamp"] is not None
    assert res["wwFuture"]["due_timestamp"] is None
    assert res["wwOpen"]["open_state"] == "open"
    assert res["wwOpen"]["due_timestamp"] is not None
    assert res["wwClosed"]["open_state"] == "closed"
    assert res["key1"] == "01040012"
    assert res["hdr"] == "MoodleSession=newval"


if __name__ == "__main__":
    test_dates_and_cookies()
    print("PASS: test_dates_and_cookies")
