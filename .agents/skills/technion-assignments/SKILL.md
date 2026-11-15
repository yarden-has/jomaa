---
name: technion-assignments
description: >-
  Fetches upcoming assignments, quizzes, and due dates from Technion Moodle
  (moodle26.technion.ac.il), Technion WeBWorK (webwork.technion.ac.il/webwork2),
  and Gradescope (gradescope.com via Moodle LTI).
  Use this skill whenever the user asks about their upcoming assignments, homework,
  deadlines, due dates, Moodle tasks, WeBWorK problem sets, or Gradescope tasks.
---

# Technion Moodle, WeBWorK & Gradescope Assignments Skill

This skill retrieves all upcoming assignments, quizzes, and homework sets from **Technion Moodle** (`https://moodle26.technion.ac.il`), **Technion WeBWorK** (`https://webwork.technion.ac.il/webwork2`), and **Gradescope** (`https://www.gradescope.com`, accessed via Moodle LTI/direct links), using Technion Microsoft SSO authentication. Sandbox tasks on Gradescope are automatically hidden.

## Safety & Anti-Lockout Rules (CRITICAL)

To protect the user's Technion Microsoft Entra ID account from rate-limiting, MFA push-spam alerts, or account lockouts:
1. **Never Retry Failed Logins Automatically**: If the script outputs `[AUTH ERROR]`, `[SAFETY BLOCK]`, or `[MFA ABORT]`, **STOP IMMEDIATELY** and inform the user. Never re-run the script in a retry loop.
2. **Never Run Concurrent Instances**: The script uses a persistent Edge browser profile in `.auth/browser_profile`. Only run one instance of `fetch_assignments.py` at a time.
3. **Do Not Kill & Restart During 2FA**: When waiting for the user to approve a 2FA prompt on their phone (`[2FA_REQUIRED]`), allow the running background task to wait (up to 3.5 minutes) rather than killing and restarting it.

---

## Prerequisites & Configuration

1. **Credentials (`.env`)**:
   Ensure a [`.env`](../../.env) file exists in the workspace root (`G:\Projects\Scraper\.env`) with:
   ```env
   TECHNION_EMAIL=your.user@campus.technion.ac.il
   TECHNION_PASSWORD=your_password
   MOODLE_URL=https://moodle26.technion.ac.il
   WEBWORK_URL=https://webwork.technion.ac.il/webwork2
   ```
   *(Optional)* You can also specify `WEBWORK_COURSES=01040064_2627a,...` in `.env` as a comma-separated list to include specific WeBWorK course IDs in addition to automatic discovery from Moodle courses.

2. **Persistent Browser Profile (`.auth/browser_profile`)**:
   The scraper uses a persistent Edge profile in `.auth/browser_profile`, preserving cookies, IndexedDB tokens, and Microsoft MFA device trust tokens across runs, as well as caching discovered WeBWorK & Gradescope course links in `.auth/webwork_courses_cache.json`.

---

## Workflow: Fetching Assignments

### Step 1: Verify `.env` Credentials
Before running the scraper, verify that `TECHNION_EMAIL` and `TECHNION_PASSWORD` are set in `.env` (do not print the password to the chat). If `TECHNION_PASSWORD` is empty, ask the user to fill it in `.env`.

### Step 2: Run the Scraper Script
Execute the scraper script using the project virtual environment:

```powershell
.\.venv\Scripts\python.exe .\.agents\skills\technion-assignments\scripts\fetch_assignments.py
```

#### Useful CLI Flags:
- `--include-closed`: Also include recently closed or past-due assignments/sets.
- `--refresh-courses`: Re-scan all Moodle course pages for new WeBWorK links instead of using `.auth/webwork_courses_cache.json`.
- `--headed`: Run the browser in visible (headed) mode for debugging or manual login fallback.
- `--output <path>`: Write the JSON report to a specific file (default: `output/assignments.json`).

### Step 3: Handle 2FA (Microsoft Authenticator) When Prompted
If the persistent browser session requires initial authentication or re-authentication, the script will initiate Technion SSO (`login.microsoftonline.com`).
- If Microsoft 2FA (Number Matching or Push Approval) is triggered, the command will stay running in the background and output a line like:
  ```text
  [2FA_REQUIRED] Matching Number: 42
  Please open Microsoft Authenticator on your phone and approve: 42
  ```
- **When you see `[2FA_REQUIRED]` in the task log**:
  1. Immediately inform the user in chat (including the **Matching Number** if shown) so they can approve the request on their phone.
  2. Wait for the background task to finish automatically once the user approves the prompt on their phone.
  3. If Microsoft asks for an SMS/OTP code (`[2FA_OTP_REQUIRED]`), ask the user for the code and pass it via `manage_task` (`send_input`).

### Step 4: Present the Results
Once the script completes, it outputs a structured summary table to stdout and saves full details to `output/assignments.json`.
Present the results clearly to the user:
- Sort assignments chronologically by **Due Date**.
- Clearly indicate the **Source** (`Moodle` vs. `WeBWorK`), **Course Name**, **Assignment / Set Name**, **Status / Due Date**, and clickable **URL**.
- Highlight any assignments due within the next **72 hours**.
