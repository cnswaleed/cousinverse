# The Cousinverse

Android and iPhone app with an admin website, all on your own Windows server.

| Folder | What it is |
|---|---|
| `server` | Voice line, accounts, chat, photos, wake-ups. Also serves the website. |
| `web` | Admin website and invite page |
| `app` | Phone app for Android and iPhone |

Firebase is used for one thing: the free signal that wakes a closed Android phone. App ID: `com.tss.thecousinverse`.

## 1. Firebase (free Spark plan, no card)

1. Register the Android app `com.tss.thecousinverse` and save `google-services.json` in `app`.
2. Project settings > Service accounts > Generate new private key. Save it as `server\keys\firebase-service-account.json`. Keep it secret.

## 2. Domain

Point a domain, for example `cousins.yourdomain.com`, at the server's live IP with an A record. A free name from duckdns.org works too. If there is a router, forward ports 80 and 443 to the server.

## 3. Server

Copy the whole `Walkie` folder to the server. Install Node.js 22 for all users. In PowerShell as Administrator:

    cd E:\Walkie\server
    powershell -ExecutionPolicy Bypass -File .\install-server.ps1 -Domain cousins.yourdomain.com

It installs the server, sets up https and prints the invite code. Run it again after every change; the domain is remembered.

- **No IIS on ports 80/443:** Caddy is downloaded and gets the certificate by itself.
- **IIS already there, and you want to leave it alone:** use a duckdns.org name and add `-HttpsPort 8443`. Forward only port 8443. The address becomes `https://yourname.duckdns.org:8443`, and the app must be built with that whole address. Port 6000 cannot be used, because browsers block it.
- **IIS already there, on the normal port:** a new IIS site `Cousinverse` is added next to your other sites. The script names any missing IIS parts, and you get the certificate once with win-acme.

## 4. Android app

On a PC with Android Studio (opened once) and Node.js 22:

    cd E:\Walkie\app
    powershell -ExecutionPolicy Bypass -File .\build-android.ps1 -Server https://cousins.yourdomain.com

Install `cousinverse.apk` and join first: the first person becomes admin. If the server is another PC, copy the file to `web\public` there, so the invite page offers it. Back up `app\keys`: without it you cannot update the app on phones.

On each phone, Family > Hearing the walkie must be all ticked. Xiaomi, Redmi, Oppo, Realme, Vivo, Infinix and Tecno phones also need **Autostart**.

## 5. iPhone without a Mac or Apple account

Cousins open `https://your-address/join?code=...` in Safari, tap **Open on iPhone**, then Share > **Add to Home Screen**. They open it from there and join. They talk and listen while it is open. When it is closed they get a notification, which plays the talk after a tap. A website cannot play sound by itself when closed.

After changing the app, `node build-web.mjs` in `app` rebuilds this version into `web\public\app`.

## 6. iPhone app (Mac needed)

With a free Apple ID add `--free` to the last command of step 4: the app then works only while open, and lasts 7 days per install. The full app needs the paid account:


1. At developer.apple.com add an App ID `com.tss.thecousinverse` with **Push Notifications** and **Push to Talk**.
2. Under Keys make an APNs key: **Sandbox & Production**, **Team Scoped**. Save it as `server\keys\AuthKey.p8`.
3. Run `install-server.ps1` again with `-AppleKeyId KEYID -AppleTeamId TEAMID`.
4. Copy `app` to the Mac without `node_modules` and `keys`, then: `bash build-ios.sh https://cousins.yourdomain.com`
5. In Xcode choose your team and run on a real iPhone. For the family: Product > Archive > TestFlight, then run the installer with `-TestFlight https://testflight.apple.com/join/...`

## Looking after it

- **Log:** `server\data\server.log`
- **Stop and start:** `Stop-ScheduledTask CousinverseServer` and `Start-ScheduledTask CousinverseServer`
- **Backup:** stop the server, copy `server\data` and `server\keys`, start it again. If you leave it stopped, Windows starts it within 5 minutes.
- **Tests:** `npm ci` and `npm test` in `server`

## When a closed phone plays the talk

| Phone | Result |
|---|---|
| App closed or swiped away, screen locked | Plays out loud, from the first word |
| Media volume at zero, Do Not Disturb, or in a call (Android) | Silent, with a "Talked on the walkie" notification. "Play loud" uses the alarm volume. |
| **Force stop** pressed in Android settings | Nothing until the app is opened again |
| iPhone | Plays through Push to Talk after the app was opened once with the walkie on |
| Walkie off, or quiet hours | Silent. The talk waits in the list. |

Keep `targetSdkVersion` at 36. From 37, Android silences audio that a push starts in a closed app.

`deploy.ps1` is the other way: everything on Firebase and Google Cloud, which needs the Blaze plan. You do not need it for your own server.
