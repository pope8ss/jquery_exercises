# Fishbowl

A pass-and-play party word game for iPhone and Android. One phone, two teams, three rounds.

## How the game works

1. **Teams.** Name your two teams and pick settings.
2. **Players.** Each player adds their name, picks a team, and secretly enters 3 words. Each one can be any person, place, or thing. Every word goes into the fishbowl.
3. **Play.** Teams alternate turns. The phone tells you who's up. You get **1 minute** to get your own team to guess as many words as you can. Tap **Got It!** and the word is saved for your team and a new one is drawn. Tap **Skip** to put a word back.
4. **Three rounds, same words:**
   - **Round 1, Describe It:** say anything except the word.
   - **Round 2, Act It Out:** no talking, charades only.
   - **Round 3, One Word:** you may say exactly one word.
5. Most words over all three rounds wins.

### Extras

- Settings for turn length (20 to 180 seconds), words per player (1 to 5), skips on/off.
- Round length: **Until empty** (classic: teams keep alternating 1 minute turns until the bowl is empty) or **1 turn each** (each team gets one minute per round, and the first team rotates each round).
- Turn summary lets you undo a word tapped by mistake; it goes back in the bowl.
- Auto-pause when the app goes to the background, plus a pause button. The word hides while paused.
- The game saves itself, so closing the app mid-game is safe (Resume Game on the home screen).
- Countdown ticks, end-of-turn buzzer, haptics, screen stays awake, Android back button support.
- Rematch with the same words, or new words with the same players.

## Project layout

```
www/            The game (HTML, CSS, plain JavaScript; no build step)
android/        Native Android project (Android Studio)
ios/            Native iOS project (Xcode)
assets/         Source artwork for the app icon and splash screen
capacitor.config.json
```

Both native apps are built with [Capacitor](https://capacitorjs.com), which wraps the `www/` game in a real native app. Change the game once in `www/`, then run `npx cap sync` to copy it into both apps.

## Running it

```bash
npm install
npm run serve            # play in a browser at http://localhost:8080
```

### Android

Requires Android Studio.

```bash
npx cap sync android
npx cap open android     # then press Run, or Build > Generate Signed Bundle for the Play Store
```

### iOS

Requires a Mac with Xcode.

```bash
npx cap sync ios
npx cap open ios         # pick your Team under Signing & Capabilities, then Run or Archive
```

### Changing the icon or splash

Replace the PNGs in `assets/` and run `npm run assets`.

## Before publishing

- App ID is `com.fishbowlgame.app` in `capacitor.config.json`. Change it to your own reverse domain before your first store upload (then run `npx cap sync`; on Android also update `applicationId` in `android/app/build.gradle`).
- Bump `versionCode` / `versionName` (Android) and the version/build (Xcode) for each release.
