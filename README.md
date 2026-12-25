# PocketMix for Windows

**[Download PocketMix for Windows (ZIP)](https://github.com/im-IYOUBI/POCKETMIX/archive/refs/heads/main.zip)**

PocketMix is a local playlist manager and audio player. Import a track list, review matches, manage a download queue and play saved tracks in your browser.

## Get started

1. Install [Node.js](https://nodejs.org/en/download) version 22.16 or newer and [FFmpeg](https://ffmpeg.org/download.html) with FFprobe. Make sure the commands `node`, `ffmpeg` and `ffprobe` are on your Windows PATH.
2. Download the ZIP above. In File Explorer, right-click it, select **Extract All**, and open the extracted folder.
3. Double-click **Download playlist.cmd**. Keep the command window open while using PocketMix. If your browser doesn't open, use the local address printed in the window.
4. Select **Import tracks**. You can paste a playlist link, paste a list of tracks or load a CSV. For long playlists, import the complete track list.

PocketMix starts with an empty library. Keep `Phone Music` and `.work` on your computer to preserve saved files and queue history. See [the Windows guide](README.txt) for playback, troubleshooting and optional Wi-Fi transfers.

## Privacy and usage

Only save audio you have permission to download. PocketMix reads Spotify metadata and sends track and artist names to external music services for matching. It downloads yt-dlp from its GitHub releases when needed. No music, account credentials or personal playlists are included.

Phone sharing is optional. Anyone with a live sharing link on your network can access the shared tracks. Use a trusted network and stop sharing when finished.
