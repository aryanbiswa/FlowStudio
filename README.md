# Flow Studio

Turn Google Flow clips into a finished educational video, remove the watermark, approve it, and publish it to YouTube + Instagram Reels.

## Run it
Double-click **Start Flow Studio.bat** (or run `npm start`). Then open http://localhost:4000.

## Workflow
1. **Studio → New video.** Click **+** to add as many clip boxes as Flow gave you (3, 10, any number).
2. Drop each clip into its box, or use **Add many…** to fill the boxes in filename order. Drag the clips to reorder them.
3. **Watermark removal.** Drag the red box over the Flow watermark. *Blur out* fills the box in from the pixels around it. *Crop edges* trims the right and bottom edges and zooms back in.
4. **Merge & remove watermark.** The clips are joined in a single FFmpeg pass. Clips with different sizes get scaled to match the first one, and clips with no audio get a silent track.
5. **Captions** (optional). *✨ Make them for me* listens to the video and writes the captions: in Hinglish (Roman script) with a free Groq key, or in English offline without one. *✍️ I'll write them* takes your own script and times it to the speech. Either way you get an editable list (text and timings) with a live preview. Wrap a word in `*stars*` to highlight it. Styles: Pop, Box and Clean, in sizes S/M/L, at the lower, middle or top of the frame.
6. **Subscribe & follow buttons** (optional, on by default). These are animated pop-ups burned into the video. YouTube gets Subscribe + bell, Instagram gets Follow. Choose end of video, mid-video (lands just after a cut between clips), or both, plus an optional 4.5 s blurred end screen. With **Auto** position, the app samples the frames during each pop-up and picks the spot with the least motion and detail. On vertical videos it avoids the areas Shorts/Reels cover with their own UI. Changing only button settings re-renders in seconds without merging the clips again.
7. Watch each version (YouTube / Instagram tabs), then **Approve & publish**. The video uploads to every platform you ticked.
8. **Dashboard.** Views, likes and comments per platform, refreshed every 30 minutes while the app runs.

## One-time setup
Open **Connections** in the app for step-by-step instructions.
- YouTube: put your OAuth client ID and secret in `.env`, then click Connect.
- Hinglish captions: paste a free Groq API key from console.groq.com/keys.
- Instagram: paste a long-lived token and your user ID. Tokens last 60 days.

## Files
- `server.js`: the API, background jobs, and OAuth
- `lib/video.js`: the FFmpeg merge and watermark pipeline (FFmpeg is bundled through npm)
- `lib/captions.js`: speech-to-text (Groq Whisper large-v3, or offline Whisper small), Hinglish rewriting, line splitting, ASS caption styles
- `lib/cta.js`: button animations, end screen, and the frame analysis that decides placement
- `lib/youtube.js`, `lib/instagram.js`: uploading and stats
- `data/`: your clips, renders, and `db.json` (it's gitignored)
