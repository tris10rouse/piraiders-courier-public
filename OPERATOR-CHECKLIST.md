# First run on the arena laptop: your checklist

This is for you, on the arena laptop, off hours (no game that day). It takes about 45 minutes. You need Drive for
desktop running on the arena laptop, signed in with your own Google account (the one the Scheduler runs as), and the
Scheduler open on any computer.

**Ready (Dec 4, 2026):** the Scheduler publishes each playback system's media list (2.204.0) and pairs machines on
their rows in **Settings › General › Playback Systems** (2.215.0; that list moved there in 2.226.0). This checklist
names the Scheduler's screens as they are today.

Write down what you see at each **Tell us** line (a phone photo of the screen is fine). Never send names of
students; the courier never shows any.

## Before you start

0. In the Scheduler, open **Settings › General › Playback Systems**. Make sure there is a row for the arena laptop
   (name it **Arena laptop**) of Kind **Daktronics Playback**, and under **Serves** tick the arena's playback system
   (its venue’s name). The Scheduler may already have added it as **Daktronics** at the arena: rename that
   one rather than adding a second. Don't press **Pair…** yet; that is Step 2.
1. On the arena laptop, open Drive for desktop and check it is signed in with your own Google account, the one the
   Scheduler runs as. Set it to **Stream files** (the gear › Preferences › Google Drive), so only the media this
   laptop plays is kept on it.
2. Check the PiRaiders folder shows in File Explorer under the Google Drive letter (for example `G:`), with
   **PiRaiders Broadcast Exchange › To Boards** inside it.
3. In the Scheduler, check the arena's playback system has at least one hype video on it for an
   upcoming game.

**Tell us:**
- Drive for desktop's drive letter (for example `G:`).
- Whether it was already on **Stream files**, or you changed it from **Mirror files** (Drive for desktop › the gear ›
  Preferences › Google Drive), and the PiRaiders folder's path in File Explorer's address bar before and after.
- How a hype video you have never opened on this laptop looks in File Explorer: a cloud icon (only online) or a
  green tick (on this laptop).
- Free space on `D:` and on `C:` (File Explorer › This PC shows it under each drive).

## 1. Download the newest build

1. On the arena laptop, open this repository's **Releases** page on GitHub and the one marked **Latest**.
2. Download the file ending in **.zip.001** (there is usually only one) and rename it so it ends in **.zip**. If there is
   also a **.zip.002**, stop and tell us: the parts must be joined first.
3. Right-click the ZIP, choose **Extract All…** and open the extracted folder.

After this first install the courier updates itself through Drive.

## 2. Install

1. In the extracted folder, open **PiRaiders Courier** and double-click **Install.cmd**. No administrator
   password is asked for; if one is, stop and tell us.
2. A black window shows a word and "Press any key to close this window." It should say **INSTALLED_AND_STARTED**.
   Write down any other word (for example STILL_RUNNING or INSTALLED_NOT_STARTED).
3. A green or red dot appears in the tray (bottom right; it may be under the **^** arrow). Its first window,
   **PiRaiders Courier · Set up this machine**, opens on its own.

**Tell us:**
- Whether a blue "Windows protected your PC" box, the antivirus, or a district message appeared, and about which
  file (most likely **node.exe**).
- Whether the tray dot showed. If not, the district may block PowerShell on this laptop: the courier still works
  without its icon, but tell us.
- Whether the window opened in **Edge** as a plain window (no address bar), or in another browser, or not at all.
  If not at all: sign out and back in once and see if it opens then.

## 3. The guided setup (four steps, one page)

If the window is closed: right-click the tray dot › **Jobs and folders…** › **Set up this machine…**.

**Step 1: the machine.**
1. **Which machine?** choose **Arena laptop**.
2. **PiRaiders folder in Google Drive:** press **Choose…** and pick the PiRaiders folder on the Drive letter.
3. Tick the arena's playback system (the one you ticked under **Serves** on the Arena laptop row). If
   "No playback systems found yet" shows, wait a minute: Drive may still be bringing the lists down.

**Step 2: pair it.**
1. In the Scheduler, go to **Settings › General › Playback Systems ›** the **Arena laptop** row **› Pair…**. It shows
   a key number and a code, once.
2. On the laptop, type the **Key number** and **The code, in groups of four**, then press **Pair**.
3. It should say **Paired with key** and the number. If it asks you to choose between machines, pick the one whose
   time matches the time shown in the Scheduler's Pair… window.
4. Pair one machine at a time. Not paired yet? Deliveries still work; the Scheduler hears from the laptop once it is.

**Step 3: point the folders.** For each job (**Videos**, **Game-night stills**, **Logos**) press **Choose
folder…** and pick the folder the Daktronics buttons play that kind of file from. The folder must be on this laptop,
not on the network.

**Step 4: practice run.** Press **Practice run**. It lists what the courier would copy and skip, with sizes and the
space left after. Nothing is copied. Check the hype video for the upcoming game is under **Videos** (the courier takes every video on the arena's
playback system; one with no Daktronics button yet is copied in and waits for its button).

Then press **Start delivering**. The tray dot turns green (or red with a reason: write the reason down). The bottom of
**Jobs and folders…** shows the version and when it last checked.

**Tell us:**
- Whether pairing worked, or the words it showed instead. If it never pairs, the district may block the Windows
  part that keeps the code safe (DPAPI, reached through PowerShell).
- The folder paths you chose for each job and which drive they are on (`C:` or `D:`), and whether any is a mapped
  network drive.
- The practice run's list: how many files it would copy and the space left after.

## 4. One real hype video delivered

1. Close the Daktronics player's playlist that uses the hype video (nothing playing it).
2. Wait up to 10 minutes, or right-click the tray dot › **Check now**. A pop-up says the video was delivered, naming the button, the size and the folder. Right-click
   the tray dot › **Recent deliveries** shows it too.
3. In the Scheduler, the hype card's **Copied to the drive** ticks itself, and the Arena laptop row shows last heard
   and free space.
4. In the Daktronics software, press the hype video's button and watch it on both screens with sound. Then tick
   **Button tested** on the hype card in the Scheduler.
5. If the Scheduler gave you a to-do "Make a Daktronics button on the Arena laptop", make the button with the name
   and file name it gives (the file is already in the folder). Right-click the tray dot › **Buttons…**: the button shows
   with a ✓.

**Tell us:**
- Whether the pop-up showed as a Windows notification (and whether Focus assist or Do not disturb hid it).
- How long the video took to arrive from the moment you published it, and its size. With **Stream files**, the first
  copy also has to download it.
- Whether the tray dot turned amber when you used **Pause until tomorrow** (then press **Resume deliveries now**).

## 5. The "file in use" test (the most important one)

The courier must never replace a file the Daktronics player has open. We need to know Windows tells it so.

1. In the Daktronics software, start the hype video playing (or load it so it is ready to play), and leave it.
2. In the Scheduler, publish a new version of that hype video to the arena's playback system (any small change).
3. Right-click the tray dot › **Check now**, then look at **Recent deliveries**.
4. It should say "The file there now is open or playing. It tries again by itself.", and the video keeps playing
   on the screens.
5. Stop the video in Daktronics and close it. Press **Check now**: the new version should be delivered.
6. Right-click the tray dot › **Restore a previous version…**: the version it replaced is listed there.

**Tell us:**
- Whether **Recent deliveries** said the file is open or playing while Daktronics had it (yes or no). If it was
  replaced while playing, stop using the courier and tell us at once.
- Whether "loaded but not playing" counted as open too.
- Whether the replaced version showed in **Restore a previous version…** (step 6).

## 6. Leave it, then tell us

Sign out and back in once: the tray dot should come back by itself within a minute.

**Tell us** (all in one message, with your notes from each section):
- Install word, tray dot, Edge window, antivirus or district messages (sections 1 to 2).
- Drive letter, Stream or Mirror, cloud-icon files, free space on `D:` (Before you start).
- Pairing worked or not (step 2), folders chosen (step 3).
- The delivery, the pop-up, how long it took (section 4).
- File in use: seen or not (section 5).
- Whether the tray dot came back after signing in again.

## How to remove it

1. Open File Explorer, type `%LOCALAPPDATA%\PiRaiders Courier` in the address bar, press Enter.
2. Double-click **Uninstall.cmd**. It should say **UNINSTALLED**. If it says **NOT_ALL_REMOVED**, something in the
   folder was open: close it and run Uninstall.cmd again.
3. It removes the courier, its Startup shortcut, its settings, its kept earlier versions and its logs. The files it
   delivered into the Daktronics folders stay where they are.
4. In the Scheduler, the Arena laptop row says "not heard from" after 2 hours; that is expected.
