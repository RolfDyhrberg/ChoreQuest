# Chore Quest

A minimalist, gamified Progressive Web App (PWA) for recurring household chores — built with plain HTML, CSS, and JavaScript (zero build tools) and backed by **Google Calendar** for storage, cross-device sync, and reliable phone notifications.

## Features

- **Flexible recurring intervals** compatible with Google Calendar `RRULE`:
  - Daily (every *N* days)
  - Weekly (e.g., *every 3 weeks on Monday*)
  - Monthly by weekday (e.g., *every 3rd Monday of the month*)
  - Monthly by date (e.g., *15th of every month*)
- **Minimalist gamification:**
  - Animated weekly completion ring & 7-day activity strip
  - Weekly score & customizable point goal
  - Scheduled-day streak (rest days with no chores never break your streak) & per-chore streaks
  - Tactile checkbox animations, subtle confetti burst, floating `+pts`, and optional chime sound
- **Google Calendar sync & notifications:**
  - Automatically creates a dedicated **Chore Quest** calendar so your main calendar stays clean
  - Google Calendar sends phone & desktop push notifications at each chore's reminder time
  - Checking off a chore marks that occurrence green with `✓` and silences its Google Calendar reminder
- **Bulk import & export:** Export all chores as **JSON**, **CSV** (for spreadsheet editing), or **`.ics`**, and mass-import from a file or pasted JSON/CSV with duplicate-skipping or replace modes (works in both Local mode and Google Calendar mode).
- **Works out of the box:** Includes a local preview mode with sample chores before connecting Google Calendar.

---

## Run Locally

Because ES modules and service workers require HTTP (not `file://`), start any static file server from this folder:

```powershell
python -m http.server 8080
```

Then open **http://localhost:8080** in your browser.

---

## Connect Google Calendar (~3 minutes, free)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g. **Chore Quest**).
2. Open **APIs & Services → Library**, search for **Google Calendar API**, and click **Enable**.
3. Open **Google Auth Platform → Audience** (or *OAuth consent screen*):
   - Choose **External**.
   - Under **Test users**, add your own Google account email.
4. Open **Clients → Create Client → Web application**.
5. Under **Authorized JavaScript origins**, add every URL you'll use, for example:
   - `http://localhost:8080` (for local testing)
   - `https://<your-username>.github.io` (when hosted on GitHub Pages)
6. Copy the generated **Client ID** (`....apps.googleusercontent.com`).
7. In Chore Quest, click the **Settings (gear)** icon, paste the Client ID, and click **Connect Google Calendar**.
   - Optional: Click **Upload local chores** to move your starter/local chores straight into your new *Chore Quest* calendar.

---

## Free Hosting & Installing on Your Phone

1. Push this folder to a GitHub repository.
2. In GitHub: **Settings → Pages → Build and deployment → Deploy from a branch** (`main`, `/ (root)`).
3. Add your `https://<your-username>.github.io` origin to your Google OAuth Client ID (step 5 above).
4. Open the URL on your phone:
   - **Android (Chrome):** Tap the menu → **Install app** / **Add to Home screen**.
   - **iOS (Safari):** Tap **Share** → **Add to Home Screen**.
