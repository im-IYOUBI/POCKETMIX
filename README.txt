PocketMix for Windows

Double-click Download playlist.cmd. Keep its window open while downloading.
The app opens at http://127.0.0.1:47321. Starting it twice reopens the same
page. To update, pause, close the command window and relaunch in the same
folder, then choose Resume queue.

IMPORTING
Choose Import tracks. For a public playlist, select Playlist link and paste
the URL. Check the count against Spotify because a link may only show the
first 100 tracks. For a private or longer playlist, select Paste tracks.
Click one song in Spotify desktop, press Ctrl+A, Ctrl+C and paste. You can
also select CSV file and choose a CSV with Track Name and Artist Name(s)
columns. Duration (ms), Track URI, Album Name and Album Image URL are
optional. Select Download tracks to begin.

To update a playlist, import it again. PocketMix continues in the same
folder and only downloads new songs. Existing files keep their names, so
PocketMix.m3u8 has the right order even if the filenames do not. Songs you
removed from the playlist leave the list, but their files are not deleted.
Check for new songs is available for linked playlists. Stop phone sharing
before importing or updating a playlist.

BROWSING AND PLAYBACK
Press / to search for tracks, artists or queue numbers. Choose Active first
in the sort menu to bring work in progress to the top. Sorting and filtering
only affect this view. The progress bar shows the share of tracks saved.
Select Skipped to review possible matches, set a link or retry skipped tracks.

Click the play button beside a saved track to listen from disk. The player
follows the original playlist order and skips unsaved tracks. Use Space to
pause or resume when focus is outside the controls. Embedded covers are
read locally when available. Otherwise PocketMix draws placeholder art.

WHILE IT RUNS
The settings gear opens Tracks at once, which controls how many songs can
be in progress. Pause before changing it. If YouTube asks for fewer requests, PocketMix waits, then
continues more slowly and speeds up again by itself. If you go offline, it
waits too. Songs stay queued in both cases. If the block lasts for hours,
it stops and keeps the queue for later.

Songs that fail for a temporary reason are tried up to three times. Songs
without a good match are marked Skipped. Retry skipped works at any time.
You can also pick a possible match or use Set link, which accepts public
track links from YouTube, SoundCloud, Bandcamp, Audiomack, Audius and
Jamendo.

PocketMix reads Spotify metadata. It sends artist and song names to YouTube
Music, then YouTube, then SoundCloud if needed.
Only download music you have permission to save.
Public search interfaces can change or be unavailable in some regions.

AUDIO
The app prefers Opus on YouTube. Audio is copied without re-encoding. New
songs get an album name, a cover when Spotify provides one, and a volume tag
for players that support ReplayGain or R128. M4A files get no volume tag.
Bitrate and recording version depend on the match. Use the provider link to
check a result.

COPYING TO YOUR PHONE
Send to phone shares the songs over Wi-Fi. Scan the code, download each zip
and extract it into the Music folder. Next time, only new songs are listed.
If Windows asks, allow Node.js on your network. Anyone with the link can
download the songs while sharing is on, so use a network you trust. It
stops after 30 minutes without use, or when you choose Stop sharing.

Or connect the unlocked phone by USB, select File transfer, and copy the
entire Mix folder under Phone Music into Internal shared storage / Music.
Open PocketMix.m3u8 in a compatible player.

FILES
The app uses Node.js 22.16+ and FFmpeg with ffprobe on PATH. It downloads
yt-dlp.exe from https://github.com/yt-dlp/yt-dlp/releases/latest, verifies
it against the release SHA-256 list and checks for updates once a week.
Keep the Phone Music and .work folders so finished songs can be skipped.
