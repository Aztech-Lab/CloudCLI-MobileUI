# Launching the app

The home-screen app is opened many times a day, and iOS kills it in the background, so most opens
are cold: the page is fetched over the VPN, then its JavaScript is parsed, compiled and run before
the first frame. The hashed assets come from the HTTP cache (`Cache-Control: immutable`; there is
no service worker over plain HTTP, see [PWA.md](PWA.md)), so a launch costs little network but all
of that CPU every time. This page is about keeping that work to what the first screen needs: the
session list and the open transcript.

## Languages

English is bundled, because it is the fallback for every missing key. Every other language is one
chunk (`locale-<code>`, grouped in `vite.config.js`), fetched only when it becomes the language,
through a small i18next backend in `src/modules/i18n/config.ts`. `main.tsx` mounts the app once
`i18nReady` resolves, so the first frame is already in the saved language: at once for English,
after one chunk for any other. The namespaces are the files in `locales/en`, so a new namespace is
registered by adding its file.
