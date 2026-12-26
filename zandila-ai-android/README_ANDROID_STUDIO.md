# Zandila AI — React Native Android Studio Guide

Proyek ini membungkus aplikasi **Zandila AI** (`https://zandilaai.vercel.app`) dalam aplikasi Android native menggunakan React Native + WebView dengan dukungan izin mikrofon dan kamera.

## Langkah Build & Deploy di Android Studio

1. Masuk ke folder `zandila-ai-android` lalu install dependency:
   ```bash
   cd zandila-ai-android
   npm install
   ```
2. Buka folder `zandila-ai-android/android` langsung di **Android Studio** (*File → Open*).
3. Tunggu proses *Gradle Sync* selesai.
4. Untuk menjalankan di HP/Emulator: klik tombol **Run (▶)** di Android Studio atau jalankan:
   ```bash
   npm run android
   ```
5. Untuk build file installer APK / Play Store AAB:
   - Di Android Studio: **Build → Build Bundle(s) / APK(s) → Build APK(s)** (atau **Generate Signed Bundle / APK** untuk rilis produksi).
   - Atau lewat terminal:
     ```bash
     npm run build:apk
     npm run build:aab
     ```
