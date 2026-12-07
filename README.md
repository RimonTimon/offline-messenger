# Offline Connect Hub (`letter`)

Native Kotlin & Jetpack Compose Android application for offline local Wi-Fi hotspot communication without internet access.

## Features
- **Host & User Pairing**: Embedded local HTTP/HTTPS (`8080`/`8443`) + WebSocket (`8081`) hub with QR code pairing and Wi-Fi-bound client loopback tunneling.
- **Direct & Group Messaging**: Text, compressed images, camera photo capture, chunked/HTTP file transfers, voice notes, reactions, replies, pins, forwarding, and 24-hour TTL auto-purge.
- **Real-Time Calls & Walkie-Talkie**: 1-to-1 audio/video calls, multi-peer group calls, and push-to-talk walkie-talkie floor control.
- **Synced Group Experiences**: Watch Party (Media3 synchronized video), Sync Music (clock-synced audio + built-in beat), Multi-Cam (synchronized shutter + torch), CCTV Room, Light Sync, Collaborative Peer Canvas, and Universal Shared Clipboard.

## GitHub Actions CI Build
Every push or pull request to `main` / `master` (or manual `workflow_dispatch` trigger) runs `.github/workflows/android-build.yml` on `ubuntu-latest` with JDK 21 and Android SDK 36 to produce:
- `letter-debug-apk` (`app/build/outputs/apk/debug/app-debug.apk`)
- `letter-release-apk` (`app/build/outputs/apk/release/app-release.apk`)
- `letter-release-aab` (`app/build/outputs/bundle/release/app-release.aab`)
